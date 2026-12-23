use super::*;
use rusqlite::{OpenFlags, MAIN_DB};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

const INVALID: &str = "Saved scan unavailable or incompatible. Run Scan Mac again.";
const WRITE: &str = "Could not save the scan. Check free space and try again.";
const VERSION: u32 = 1;

extern "C" {
    fn sg_data_uuid(buffer: *mut libc::c_char, capacity: usize) -> i32;
}
fn disk() -> Result<String, String> {
    let mut buffer = [0u8; 128];
    // SAFETY: the helper writes at most buffer.len() bytes including the terminator.
    if unsafe { sg_data_uuid(buffer.as_mut_ptr().cast(), buffer.len()) } == 0 {
        return Err(INVALID.into());
    }
    Ok(std::ffi::CStr::from_bytes_until_nul(&buffer)
        .map_err(|_| INVALID)?
        .to_string_lossy()
        .into_owned())
}

// Hold one directory lock across publication, deletion and reads, even with multiple app copies.
pub struct History {
    dir: PathBuf,
    _lock: fs::File,
}
impl History {
    pub fn open(dir: PathBuf) -> Result<Self, String> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .map_err(|_| WRITE)?;
        let m = fs::symlink_metadata(&dir).map_err(|_| INVALID)?;
        if !m.is_dir() || m.mode() & 0o077 != 0 {
            return Err(INVALID.into());
        }
        // macOS may present a symlinked parent (for example /var). SQLite
        // NOFOLLOW must still reject a symlink at the database itself.
        let dir = dir.canonicalize().map_err(|_| INVALID)?;
        let lock = fs::File::open(&dir).map_err(|_| INVALID)?;
        lock.try_lock()
            .map_err(|_| "Another copy of SpaceGlance is updating scan history.")?;
        let store = Self { dir, _lock: lock };
        store.remove("writing.sqlite")?;
        store.remove("writing.sqlite-journal")?;
        store.remove("choice.tmp")?;
        Ok(store)
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        match fs::remove_file(self.dir.join(name)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not delete the saved scan.".into()),
        }
    }
    fn enabled(&self) -> Option<bool> {
        fs::read(self.dir.join("choice")).ok().map(|s| s == b"yes")
    }
    pub fn configure(&self, enabled: Option<bool>, clear: bool) -> Result<(), String> {
        if clear || enabled == Some(false) {
            self.remove("last.sqlite")?;
        }
        if let Some(yes) = enabled {
            let temp = self.dir.join("choice.tmp");
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&temp)
                .map_err(|_| WRITE)?;
            file.write_all(if yes { b"yes" } else { b"no" })
                .map_err(|_| WRITE)?;
            fs::rename(temp, self.dir.join("choice")).map_err(|_| WRITE)?;
        }
        Ok(())
    }
    fn read(&self, access: &Access) -> Result<(Connection, Value), String> {
        if self.enabled() != Some(true) {
            return Err(INVALID.into());
        }
        let path = self.dir.join("last.sqlite");
        let meta = fs::symlink_metadata(&path).map_err(|_| INVALID)?;
        if !meta.is_file() || meta.mode() & 0o077 != 0 {
            return Err(INVALID.into());
        }
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(|_| INVALID)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
            .map_err(|_| INVALID)?;
        let raw: String = db
            .query_row("SELECT info FROM snapshot", [], |r| r.get(0))
            .map_err(|_| INVALID)?;
        let mut info: Value = serde_json::from_str(&raw).map_err(|_| INVALID)?;
        if info["version"] != VERSION
            || info["disk"] != disk()?
            || info["access"] != access.label()
            || info["roots"] != json!(access.roots())
            || info["stamp"].as_u64().is_none()
            || info["scan"]["examined"].as_u64().is_none()
            || info["scan"]["allocated"].as_u64().is_none()
            || info["scan"]["seconds"].as_u64().is_none()
            || info["skipped"].as_u64().is_none()
        {
            return Err(INVALID.into());
        }
        info["storage"] = json!(meta.len());
        Ok((db, info))
    }
    pub fn status(&self, access: Option<&Access>) -> Value {
        let mut status = json!({"enabled":self.enabled()});
        if self.dir.join("last.sqlite").exists() {
            match access.and_then(|a| self.read(a).ok()) {
                Some((_, info)) => {
                    status["last"] = json!({"stamp":info["stamp"],"storage":info["storage"],
                    "examined":info["scan"]["examined"],"allocated":info["scan"]["allocated"],"skipped":info["skipped"]})
                }
                None => status["invalid"] = json!(true),
            }
        }
        status
    }
    pub fn restore(&self, access: Access) -> Result<View, String> {
        let (db, info) = self.read(&access)?;
        let catalog = Catalog(Arc::new(Mutex::new(db)), info["stamp"].as_u64());
        let mut view = catalog
            .load(Path::new("/"), access, &AtomicBool::new(false))?
            .ok_or(INVALID)?;
        view.startup_scan = Some(info["scan"].clone());
        view.volume_snapshot = Some(info["volume"].clone());
        view.unavailable_roots =
            serde_json::from_value(info["unavailable"].clone()).map_err(|_| INVALID)?;
        Ok(view)
    }
    pub fn save(&self, view: &View) -> Result<(), String> {
        if self.enabled() != Some(true)
            || view.folder != Path::new("/")
            || view.saved_at.is_some()
            || view.startup_scan.is_none()
        {
            return Err(INVALID.into());
        }
        let catalog = view.catalog.as_ref().ok_or(WRITE)?;
        let temp = self.dir.join("writing.sqlite");
        let file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temp)
            .map_err(|_| WRITE)?;
        let result = (|| -> Result<(), String> {
            catalog
                .0
                .lock()
                .map_err(|_| WRITE)?
                .backup(MAIN_DB, &temp, None)
                .map_err(|_| WRITE)?;
            let db = Connection::open(&temp).map_err(|_| WRITE)?;
            db.execute_batch("PRAGMA journal_mode=OFF; CREATE TABLE snapshot(info TEXT NOT NULL);")
                .map_err(|_| WRITE)?;
            let stamp = view
                .startup_scan
                .as_ref()
                .and_then(|s| s["completedAt"].as_u64())
                .ok_or(INVALID)?;
            let info = json!({"version":VERSION,"disk":disk()?,"stamp":stamp,"access":view.access.label(),
                "roots":view.access.roots(),"scan":view.startup_scan,"volume":view.volume_snapshot,
                "unavailable":view.unavailable_roots,"skipped":view.skipped + view.links});
            let root = Listing {
                key: view.root_id,
                rows: view
                    .entries
                    .iter()
                    .map(|(path, e)| Row {
                        name: path.to_string_lossy().into_owned(),
                        key: e.identity,
                        kind: e.kind,
                        bytes: e.size.bytes,
                        skipped: e.size.skipped,
                        links: e.size.links,
                    })
                    .collect(),
                types: view.file_types.clone().unwrap_or_default(),
                skipped: view.skipped,
                omitted: view.omitted.clone(),
                links: view.links,
            };
            db.execute(
                "INSERT INTO folders VALUES ('/',?)",
                [bincode::serialize(&root).map_err(|_| WRITE)?],
            )
            .map_err(|_| WRITE)?;
            db.execute("INSERT INTO snapshot VALUES (?)", [info.to_string()])
                .map_err(|_| WRITE)?;
            db.close().map_err(|_| WRITE)?;
            file.sync_all().map_err(|_| WRITE)?;
            fs::rename(&temp, self.dir.join("last.sqlite")).map_err(|_| WRITE.to_string())
        })();
        if result.is_err() {
            let _ = self.remove("writing.sqlite");
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore = "creates a synthetic six-million-entry index and reopens it in a separate process"]
    fn large_history() {
        const CHILD: &str = "SPACEGLANCE_TEST_HISTORY";
        if let Some(dir) = std::env::var_os(CHILD) {
            let start = Instant::now();
            let history = History::open(dir.into()).unwrap();
            let status = history.status(Some(&Access::Full));
            assert_eq!(status["last"]["examined"], 6_000_000);
            println!(
                "Summary {:?}, bytes {}",
                start.elapsed(),
                status["last"]["storage"]
            );
            let start = Instant::now();
            let view = history.restore(Access::Full).unwrap();
            assert!(view.known(Path::new("/Users")));
            println!("Overview {:?}", start.elapsed());
            let index = view.catalog.unwrap();
            for path in ["/Users", "/Users/998"] {
                let start = Instant::now();
                let folder = index
                    .load(Path::new(path), Access::Full, &AtomicBool::new(false))
                    .unwrap()
                    .unwrap();
                let mut page = folder.listing(&PageRequest::default());
                if path == "/Users" {
                    // All 6,000 equal allocations are smaller than 0.1%.
                    assert_eq!(page["paging"]["visibleCount"], 0);
                    assert_eq!(page["paging"]["positive"], 6000);
                    page = folder.listing(&serde_json::from_value(json!({"others":true})).unwrap());
                }
                assert_eq!(page["rows"].as_array().unwrap().len(), 100);
                println!("{path} including first page {:?}", start.elapsed());
            }
            return;
        }
        let dir = std::env::temp_dir().join(format!("sg-large-{}", std::process::id()));
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let root = Path::new("/");
        let mut view = View::new(root, root).unwrap();
        view.entries.insert(
            "/Users".into(),
            Entry {
                kind: Kind::Folder,
                selectable: false,
                identity: (1, 1),
                size: Measure::default(),
            },
        );
        view.startup_scan = Some(
            json!({"completedAt":1000,"examined":6000000,"allocated":24576000000u64,"seconds":180}),
        );
        let index = Builder::new().unwrap();
        let listing = |n, kind| Listing {
            key: (1, 1),
            types: vec![],
            skipped: 0,
            omitted: vec![],
            links: 0,
            rows: (0..n)
                .map(|i| Row {
                    name: format!("{i}"),
                    key: (1, i),
                    kind,
                    bytes: 4096,
                    skipped: 0,
                    links: 0,
                })
                .collect(),
        };
        index
            .store(Path::new("/Users"), listing(6000, Kind::Folder))
            .unwrap();
        let data = bincode::serialize(&listing(1000, Kind::File)).unwrap();
        for i in 0..6000 {
            index
                .db
                .prepare_cached("INSERT INTO folders VALUES(?,?)")
                .unwrap()
                .execute((format!("/Users/{i}"), &data))
                .unwrap();
        }
        view.catalog = index.finish();
        let history = History::open(dir.clone()).unwrap();
        history.configure(Some(true), false).unwrap();
        let start = Instant::now();
        history.save(&view).unwrap();
        println!("Save {:?}", start.elapsed());
        drop(history);
        drop(view);
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["large_history", "--ignored", "--nocapture"])
            .env(CHILD, &dir)
            .status()
            .unwrap();
        fs::remove_dir_all(dir).unwrap();
        assert!(child.success());
    }
}
