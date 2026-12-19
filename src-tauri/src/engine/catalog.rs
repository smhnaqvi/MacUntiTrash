// Live scans use private temporary databases. Saved scans open a read-only copy.
pub mod history;
use super::*;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Catalog(Arc<Mutex<Connection>>, Option<u64>);

#[derive(Serialize, Deserialize)]
struct Row {
    name: String,
    key: Key,
    kind: Kind,
    bytes: u64,
    skipped: usize,
    links: usize,
}

#[derive(Serialize, Deserialize)]
struct Listing {
    key: Key,
    rows: Vec<Row>,
    types: Vec<Category>,
    skipped: usize,
    omitted: Vec<PathBuf>,
    links: usize,
}

struct Frame {
    path: PathBuf,
    row: Row,
    children: Vec<Row>,
    types: FileIndex,
    omitted: Vec<PathBuf>,
    package_bytes: u64,
    readable: bool,
}

pub(super) struct Builder {
    db: Connection,
    stack: Vec<Frame>,
    failed: bool,
}

impl Builder {
    pub fn new() -> rusqlite::Result<Self> {
        let db = Connection::open("")?;
        db.execute_batch(
            "PRAGMA cache_size=-16384; PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF; PRAGMA page_size=4096; PRAGMA max_page_count=524288;
            CREATE TABLE folders(path TEXT PRIMARY KEY, listing BLOB NOT NULL) WITHOUT ROWID;
            BEGIN;",
        )?;
        Ok(Self {
            db,
            stack: Vec::new(),
            failed: false,
        })
    }

    pub fn finish(mut self) -> Option<Catalog> {
        self.close_until(None);
        if self.failed {
            return None;
        }
        self.db
            .execute_batch("COMMIT; PRAGMA query_only=ON;")
            .ok()?;
        Some(Catalog(Arc::new(Mutex::new(self.db)), None))
    }

    fn store(&self, path: &Path, listing: Listing) -> Option<()> {
        let data = bincode::serialize(&listing).ok()?;
        self.db
            .prepare_cached("INSERT INTO folders VALUES (?,?)")
            .ok()?
            .execute((path.to_str()?, data))
            .ok()?;
        Some(())
    }

    // The scanner visits a complete subtree before moving to the next sibling.
    // Flush completed directories bottom-up, retaining only the open branch.
    pub fn close_until(&mut self, next: Option<&Path>) {
        while self
            .stack
            .last()
            .is_some_and(|f| !next.is_some_and(|p| p.starts_with(&f.path)))
        {
            let f = self.stack.pop().unwrap();
            if f.row.kind == Kind::Package {
                for parent in &mut self.stack {
                    let bytes = std::mem::take(&mut parent.package_bytes);
                    parent.types.record_package(
                        f.path.strip_prefix(&parent.path).unwrap(),
                        bytes,
                        f.row.key,
                    );
                }
            } else if f.readable && !self.failed {
                let listing = Listing {
                    key: f.row.key,
                    rows: f.children,
                    types: f.types.finish(),
                    skipped: f.row.skipped,
                    omitted: f.omitted,
                    links: f.row.links,
                };
                if self.store(&f.path, listing).is_none() {
                    self.failed = true;
                }
            }
            if let Some(parent) = self.stack.last_mut() {
                parent.children.push(f.row);
            }
        }
    }

    pub fn directory(&mut self, path: &Path, m: &fs::Metadata, package: bool) {
        if self.failed || self.in_package() {
            return;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            self.failed = true;
            return;
        };
        self.stack.push(Frame {
            path: path.into(),
            children: vec![],
            types: FileIndex::default(),
            omitted: vec![],
            package_bytes: 0,
            readable: false,
            row: Row {
                name: name.into(),
                key: key(m),
                kind: if package { Kind::Package } else { Kind::Folder },
                bytes: 0,
                skipped: 0,
                links: 0,
            },
        });
    }

    fn in_package(&self) -> bool {
        self.stack
            .last()
            .is_some_and(|f| f.row.kind == Kind::Package)
    }

    pub fn opened(&mut self) {
        if let Some(f) = self.stack.last_mut() {
            f.readable = true;
        }
    }

    pub fn skip(&mut self, path: &Path, link: bool) {
        for f in &mut self.stack {
            if link {
                f.row.links += 1;
            } else {
                record_skip(&mut f.row.skipped, &mut f.omitted, path);
            }
        }
    }

    pub fn file(&mut self, path: &Path, m: &fs::Metadata, bytes: u64) {
        if self.failed {
            return;
        }
        let packaged = self.in_package();
        let Some(text) = path.to_str() else {
            self.failed = true;
            return;
        };
        for f in &mut self.stack {
            if f.types.count_file(m) {
                f.row.bytes += bytes;
                if packaged {
                    f.package_bytes += bytes;
                } else {
                    let relative = Path::new(&text[f.path.as_os_str().len() + 1..]);
                    f.types.record_file(relative, bytes, key(m));
                }
            }
        }
        if !packaged {
            if let Some(f) = self.stack.last_mut() {
                f.children.push(Row {
                    name: path.file_name().unwrap().to_string_lossy().into_owned(),
                    key: key(m),
                    kind: Kind::File,
                    bytes,
                    skipped: 0,
                    links: 0,
                });
            }
        }
    }
}

impl Catalog {
    pub fn is_saved(&self) -> bool { self.1.is_some() }
    pub fn load(
        &self,
        path: &Path,
        access: Access,
        cancel: &AtomicBool,
    ) -> Result<Option<View>, String> {
        if cancel.load(Ordering::Relaxed) {
            return Err("Scan stopped.".into());
        }
        // Browsing a saved listing must never stat a protected directory.
        let root = Path::new("/");
        let mut view = if let Some(stamp) = self.1 {
            let mut v = View::new(root, root)?;
            v.folder = path.to_owned();
            v.saved_at = Some(stamp);
            v.volume_snapshot = Some(Value::Null);
            v
        } else {
            access.check(path)?;
            View::new(root, path)?
        };
        let data: Option<Vec<u8>> = self
            .0
            .lock()
            .map_err(|_| "Index unavailable.")?
            .query_row(
                "SELECT listing FROM folders WHERE path=?",
                [path.to_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "Index unavailable. Run Scan Mac again.")?;
        let Some(data) = data else { return Ok(None) };
        if cancel.load(Ordering::Relaxed) {
            return Err("Scan stopped.".into());
        }
        use bincode::Options;
        let mut listing: Listing = bincode::DefaultOptions::new()
            .with_fixint_encoding()
            .with_limit(data.len() as u64)
            .deserialize(&data)
            .map_err(|_| "Invalid index. Run Scan Mac again.")?;
        if self.1.is_some() {
            view.folder_id = listing.key;
        } else if view.folder_id != listing.key {
            return Err("Folder changed. Run Scan Mac again.".into());
        }
        for row in listing.rows {
            if cancel.load(Ordering::Relaxed) {
                return Err("Scan stopped.".into());
            }
            view.entries.insert(
                path.join(row.name),
                Entry {
                    identity: row.key,
                    kind: row.kind,
                    selectable: false,
                    size: Measure {
                        bytes: row.bytes,
                        skipped: row.skipped,
                        links: row.links,
                        ..Default::default()
                    },
                },
            );
        }
        for group in &mut listing.types {
            group.resolve(path);
        }
        view.file_types = Some(listing.types);
        view.skipped = listing.skipped;
        view.links = listing.links;
        view.omitted = listing.omitted;
        view.access = access;
        view.catalog = Some(self.clone());
        if self.1.is_none() { view.note = "Read-only snapshot from Scan Mac. Scan again to check for changes.".into(); }
        Ok(Some(view))
    }
}
