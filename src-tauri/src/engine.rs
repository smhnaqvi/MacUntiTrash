mod access;
pub use access::Access;
mod pages;
pub use pages::PageRequest;
mod catalog;
pub use catalog::{Catalog, history::History};
mod file_types;
use file_types::{Category, FileIndex};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::ffi::CString;
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Read;
use std::os::macos::fs::MetadataExt as MacMetadata;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
const SF_DATALESS: u32 = 0x40000000;

extern "C" {
    fn sg_package(path: *const std::ffi::c_char) -> i32;
    fn sg_running(identifier: *const std::ffi::c_char) -> i32;
}

fn package(path: &Path) -> bool {
    if matches!(
        path.extension().and_then(|s| s.to_str()),
        Some(
            "app"
                | "bundle"
                | "framework"
                | "photoslibrary"
                | "photolibrary"
                | "sparsebundle"
                | "backupbundle"
        )
    ) {
        return true;
    }
    path.to_str()
        .and_then(|s| CString::new(s).ok())
        .is_none_or(|s| unsafe { sg_package(s.as_ptr()) != 0 })
}
fn running(id: &str) -> bool {
    CString::new(id).is_ok_and(|s| unsafe { sg_running(s.as_ptr()) != 0 })
}
type Key = (u64, u64);
fn key(m: &fs::Metadata) -> Key {
    (m.dev(), m.ino())
}

fn unavailable(path: &Path, m: &fs::Metadata) -> bool {
    m.st_flags() & SF_DATALESS != 0 || path.extension().is_some_and(|ext| ext == "icloud")
}
fn local(path: &Path) -> Result<fs::Metadata, String> {
    let m = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if m.file_type().is_symlink()
        || unavailable(path, &m)
        || path.canonicalize().ok().as_deref() != Some(path)
    {
        return Err("Linked, unavailable or cloud-only path. Choose a local item.".into());
    }
    Ok(m)
}

#[derive(Clone, Default, Debug, PartialEq)]
pub struct Measure {
    bytes: u64,
    shared: BTreeMap<Key, u64>,
    fingerprint: u64,
    skipped: usize,
    omitted: Vec<PathBuf>,
    links: usize,
    uninstaller: bool,
    unexpected_build_member: bool,
}
// Counts cover all skips. Retain a bounded sample of locations for the coverage panel.
fn record_skip(count: &mut usize, locations: &mut Vec<PathBuf>, path: &Path) {
    *count += 1;
    if locations.len() < 24 && path.to_str().is_some() && !locations.iter().any(|p| p == path) {
        locations.push(path.to_owned());
    }
}
fn compiler_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if name.starts_with("s-") && name.ends_with(".lock") {
        return true;
    }
    let session_directory = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.starts_with("s-"));
    session_directory
        && (matches!(
            name,
            "dep-graph.bin" | "query-cache.bin" | "work-products.bin"
        ) || name.ends_with(".o")
            || name.ends_with(".pre-lto.bc"))
}
struct StartupDisk {
    system: u64,
    data: Option<u64>,
}

impl StartupDisk {
    fn allows(&self, path: &Path, device: u64) -> bool {
        // The user-facing tree already exposes the Data volume through firmlinks.
        // Skip its backing mount and mounts belonging to other disks.
        !path.starts_with("/System/Volumes")
            && !path.starts_with("/Volumes")
            && (device == self.system || self.data == Some(device))
    }
}

// Paths are borrowed only for this visit. Hard links count as separate directory entries.
pub enum Visit<'a> {
    Scope(&'a Path),
    Folder(&'a Path),
    Entry(&'a Path), // containing directory, including entries we cannot read
    Skipped,
    FileAllocation {
        bytes: u64,
        shared: Option<Key>,
        startup: bool,
    },
    Locations {
        folder: &'a Path,
        handled: usize,
        total: usize,
    },
}

#[cfg(test)]
fn measure(path: &Path, cancel: &AtomicBool) -> Result<Measure, String> {
    measure_in_scope(path, cancel, None, &mut |_| {}, None, None, false)
}

fn measure_for_transfer(
    path: &Path,
    report: &mut dyn FnMut(Visit<'_>),
) -> Result<Measure, String> {
    let stamp = |m: &fs::Metadata| {
        (key(m), m.mode(), m.size(), m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec())
    };
    let before = stamp(&local(path)?);
    let cancel = AtomicBool::new(false);
    let observed = measure_in_scope(path, &cancel, None, report, None, None, false)?;
    // Compare another summary rather than keeping metadata for every entry.
    // The final root check also catches changes after its second listing.
    if measure_in_scope(path, &cancel, None, report, None, None, false)? != observed
        || stamp(&local(path)?) != before
    {
        return Err("Changed during review. Scan again before moving.".into());
    }
    Ok(observed)
}

fn measure_in_scope(
    path: &Path,
    cancel: &AtomicBool,
    startup: Option<&StartupDisk>,
    report: &mut dyn FnMut(Visit<'_>),
    mut types: Option<(&mut FileIndex, bool)>,
    mut builder: Option<&mut catalog::Builder>,
    report_allocations: bool,
) -> Result<Measure, String> {
    let mut result = Measure::default();
    let mut digest = DefaultHasher::new();
    let dev = local(path)?.dev();
    let mut pending = vec![path.to_owned()];
    let mut active_package: Option<(PathBuf, Key, u64)> = None;
    while let Some(entry) = pending.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("Scan stopped.".into());
        }
        // The outer listing already counted the top-level entry.
        if entry != path {
            report(Visit::Entry(entry.parent().unwrap_or(path)));
        }
        if active_package
            .as_ref()
            .is_some_and(|(path, _, _)| !entry.starts_with(path))
        {
            if let (Some((index, _)), Some((path, identity, bytes))) =
                (types.as_mut(), active_package.take())
            {
                index.record_package(&path, bytes, identity);
            }
        }
        if let Some(b) = &mut builder { b.close_until(Some(&entry)); }
        if startup.is_some() && entry.to_str().is_none() {
            report(Visit::Skipped);
            if let Some(b) = &mut builder { b.skip(&entry, false); }
            record_skip(&mut result.skipped, &mut result.omitted, &entry);
            continue;
        }
        let Ok(m) = fs::symlink_metadata(&entry) else {
            report(Visit::Skipped);
            if let Some(b) = &mut builder { b.skip(&entry, false); }
            record_skip(&mut result.skipped, &mut result.omitted, &entry);
            continue;
        };
        (
            &entry,
            key(&m),
            m.mode(),
            m.size(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
            m.nlink(),
            m.st_flags(),
            m.blocks(),
        )
            .hash(&mut digest);
        if !startup.map_or(m.dev() == dev, |disk| disk.allows(&entry, m.dev()))
            // Match direct Scan Mac listings: a link named *.icloud is
            // still a link, and its target is never inspected.
            || (!(startup.is_some() && m.file_type().is_symlink()) && unavailable(&entry, &m))
        {
            report(Visit::Skipped);
            if let Some(b) = &mut builder { b.skip(&entry, false); }
            record_skip(&mut result.skipped, &mut result.omitted, &entry);
            continue;
        }
        if m.file_type().is_symlink() {
            report(Visit::Skipped);
            if let Some(b) = &mut builder { b.skip(&entry, true); }
            result.links += 1;
            continue;
        }
        if entry
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains("uninstall")
        {
            result.uninstaller = true
        }
        if path.ends_with("incremental") && m.is_file() && !compiler_file(&entry) {
            result.unexpected_build_member = true;
        }
        if m.is_dir() {
            if let Some((_, top_is_package)) = &types {
                if active_package.is_none()
                    && (if entry == path {
                        *top_is_package
                    } else {
                        package(&entry)
                    })
                {
                    active_package = Some((entry.clone(), key(&m), 0));
                }
            }
            if let Some(b) = &mut builder { b.directory(&entry, &m, active_package.is_some()); }
            let Ok(entries) = fs::read_dir(&entry) else {
                report(Visit::Skipped);
                if let Some(b) = &mut builder { b.skip(&entry, false); }
                record_skip(&mut result.skipped, &mut result.omitted, &entry);
                continue;
            };
            if let Some(b) = &mut builder { b.opened(); }
            report(Visit::Folder(&entry));
            let start = pending.len();
            for child in entries {
                if cancel.load(Ordering::Relaxed) {
                    return Err("Scan stopped.".into());
                }
                match child {
                    Ok(child) => pending.push(child.path()),
                    Err(_) => {
                        report(Visit::Entry(&entry));
                        report(Visit::Skipped);
                        if let Some(b) = &mut builder { b.skip(&entry, false); }
                        record_skip(&mut result.skipped, &mut result.omitted, &entry);
                    }
                }
            }
            // Stable traversal makes the metadata digest reproducible.
            pending[start..].sort_unstable();
            // Match the ascending top-level order for shared file attribution.
            if startup.is_some() { pending[start..].reverse(); }
        } else if m.is_file() {
            let bytes = m.blocks().saturating_mul(512);
            if let Some(b) = &mut builder { b.file(&entry, &m, bytes); }
            if let Some((index, _)) = &mut types {
                if index.count_file(&m) {
                    if let Some((_, _, package_bytes)) = &mut active_package {
                        *package_bytes += bytes;
                    } else {
                        index.record_file(&entry, bytes, key(&m));
                    }
                }
            }
            if m.nlink() == 1 || result.shared.insert(key(&m), bytes).is_none() {
                result.bytes += bytes;
                if report_allocations {
                    report(Visit::FileAllocation {
                        bytes,
                        shared: (m.nlink() > 1).then(|| key(&m)),
                        startup: startup.is_some(),
                    });
                }
            }
        } else if startup.is_some() {
            report(Visit::Skipped);
            if let Some(b) = &mut builder { b.skip(&entry, false); }
            record_skip(&mut result.skipped, &mut result.omitted, &entry);
        }
    }
    if let (Some((index, _)), Some((path, identity, bytes))) = (types, active_package) {
        index.record_package(&path, bytes, identity);
    }
    result.fingerprint = digest.finish();
    Ok(result)
}

#[derive(Clone, Copy, PartialEq, Debug)]
#[derive(serde::Serialize, serde::Deserialize)]
enum Kind {
    Folder,
    File,
    Build,
    Package,
    Bundle,
    Cache,
    Preferences,
    Data,
    Container,
}
impl Kind {
    fn copy(self) -> (&'static str, &'static str) {
        match self {
            Self::Folder => ("Folder", "Open to locate the children using space."),
            Self::File => ("File", "Review in Finder. Moving this file removes it from its original location."),
            Self::Package => ("Package", "Reviewed as one unit. Inspect in Finder."),
            Self::Build => ("Cargo incremental build", "Cargo cache tag, project manifest and profile fingerprints found. Stop active builds. The next build may take longer. Inspect for anything you saved here."),
            Self::Bundle => ("Application", "Moves this app bundle. Reinstall to use it again."),
            Self::Cache => ("App cache", "Exact bundle ID in Caches. The app may regenerate or download these files."),
            Self::Preferences => ("App preferences", "Exact bundle ID in Preferences. Moving this file can reset settings."),
            Self::Data => ("Application data", "Exact bundle ID in Application Support. This can contain your only copy of a project or database."),
            Self::Container => ("Private container", "Exact bundle ID in Containers. Documents and databases inside move with it."),
        }
    }
    fn selectable(self) -> bool {
        !matches!(self, Self::Folder | Self::Package)
    }
}
#[derive(Clone, PartialEq)]
struct Entry {
    size: Measure,
    kind: Kind,
    identity: Key,
    selectable: bool,
}
pub struct View {
    pub root: PathBuf,
    pub folder: PathBuf,
    root_id: Key,
    folder_id: Key,
    pub app_id: Option<String>,
    pub library: Option<PathBuf>,
    library_id: Option<Key>,
    entries: BTreeMap<PathBuf, Entry>,
    // Only explicit picks survive navigation, with their original snapshot and parent identity.
    retained: BTreeMap<PathBuf, (Entry, Key)>,
    // A failed offscreen selection can be reopened only in its original parent.
    retry_parents: BTreeMap<PathBuf, Key>,
    omitted: Vec<PathBuf>,
    pub skipped: usize,
    pub links: usize,
    pub note: String,
    pub volume_snapshot: Option<Value>,
    pub catalog: Option<catalog::Catalog>,
    pub access: Access,
    unavailable_roots: Vec<PathBuf>,
    pub startup_scan: Option<Value>,
    pub saved_at: Option<u64>,
    pub captured_at: Option<u64>,
    file_types: Option<Vec<Category>>,
}
fn protected(path: &Path) -> bool {
    [
        "/System",
        "/Library",
        "/usr",
        "/bin",
        "/sbin",
        "/private/etc",
    ]
    .iter()
    .any(|p| path.starts_with(p))
        || path.components().any(|p| {
            matches!(
                p.as_os_str().to_str(),
                Some(
                    "Backups.backupdb"
                        | ".Trash"
                        | ".Trashes"
                        | "Group Containers"
                        | "Mobile Documents"
                        | "MobileSync"
                )
            )
        })
}
fn within_package(path: &Path) -> bool {
    path.ancestors()
        .any(|p| p.is_dir() && package(p) && p != Path::new("/"))
}
fn build_output(path: &Path, scope: &Path) -> bool {
    let Some(profile) = path.parent() else {
        return false;
    };
    let Some(target) = profile.parent() else {
        return false;
    };
    let Some(project) = target.parent().filter(|p| p.starts_with(scope)) else {
        return false;
    };
    if !path.ends_with("incremental")
        || !matches!(
            profile.file_name().and_then(|s| s.to_str()),
            Some("debug" | "release")
        )
        || !target.ends_with("target")
        || !local(&project.join("Cargo.toml")).is_ok_and(|m| m.is_file())
        || !local(&profile.join(".fingerprint")).is_ok_and(|m| m.is_dir())
    {
        return false;
    }
    let tag = target.join("CACHEDIR.TAG");
    let signature = b"Signature: 8a477f597d28d172789f06886806bc55";
    let mut buf = [0; 43];
    local(&tag).is_ok_and(|m| m.is_file())
        && fs::File::open(tag)
            .and_then(|mut f| f.read_exact(&mut buf))
            .is_ok()
        && &buf == signature
}
fn bundle_identifier(app: &Path) -> Result<String, String> {
    let info = app.join("Contents/Info.plist");
    if !local(&info).is_ok_and(|m| m.is_file() && m.len() < 4 * 1024 * 1024) {
        return Err("Cannot inspect the local Info.plist.".into());
    }
    let plist = plist::Value::from_file(info).map_err(|e| e.to_string())?;
    let text = |k| plist.as_dictionary()?.get(k)?.as_string();
    let executable = text("CFBundleExecutable").ok_or("Missing application executable.")?;
    if Path::new(executable).file_name().and_then(|s| s.to_str()) != Some(executable)
        || !local(&app.join("Contents/MacOS").join(executable))
            .is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
    {
        return Err("Cannot verify the bundle executable.".into());
    }
    let id = text("CFBundleIdentifier").ok_or("Missing bundle identifier.")?;
    if text("CFBundlePackageType") != Some("APPL")
        || !id.contains('.')
        || !id
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
    {
        return Err("Invalid application identity.".into());
    }
    Ok(id.into())
}
impl View {
    fn new(root: &Path, folder: &Path) -> Result<Self, String> {
        Ok(Self {
            root: root.into(),
            folder: folder.into(),
            root_id: key(&local(root)?),
            folder_id: key(&local(folder)?),
            app_id: None,
            library: None,
            library_id: None,
            entries: BTreeMap::new(),
            retained: BTreeMap::new(),
            retry_parents: BTreeMap::new(),
            omitted: Vec::new(),
            skipped: 0,
            links: 0,
            note: String::new(),
            volume_snapshot: None,
            catalog: None,
            access: Access::Full,
            unavailable_roots: Vec::new(),
            startup_scan: None,
            saved_at: None,
            captured_at: None,
            file_types: None,
        })
    }
    // Only a completed live measurement gets a new timestamp. Index loads
    // and saved snapshots also use new(), but may describe much older data.
    fn finish_scan(mut self) -> Self {
        self.captured_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|elapsed| elapsed.as_millis() as u64);
        self
    }
    fn add(
        &mut self,
        path: PathBuf,
        kind: Kind,
        cancel: &AtomicBool,
        allowed: bool,
    ) -> Result<(), String> {
        self.add_in_scope(path, kind, cancel, allowed, None, &mut |_| {}, None, None, false)
    }

    fn add_in_scope(
        &mut self,
        path: PathBuf,
        kind: Kind,
        cancel: &AtomicBool,
        allowed: bool,
        startup: Option<&StartupDisk>,
        report: &mut dyn FnMut(Visit<'_>),
        index: Option<&mut FileIndex>,
        builder: Option<&mut catalog::Builder>,
        report_allocations: bool,
    ) -> Result<(), String> {
        let m = local(&path)?;
        let size = measure_in_scope(
            &path,
            cancel,
            startup,
            report,
            index.map(|index| (index, kind == Kind::Package)),
            builder,
            report_allocations,
        )?;
        self.skipped += size.skipped;
        self.omitted
            .extend(size.omitted.iter().take(24 - self.omitted.len()).cloned());
        self.links += size.links;
        let kind = if kind == Kind::Build
            && (size.skipped > 0 || size.links > 0 || size.unexpected_build_member)
        {
            Kind::Folder
        } else {
            kind
        };
        let selectable = allowed && kind.selectable() && size.skipped == 0;
        self.entries.insert(
            path,
            Entry {
                size,
                kind,
                identity: key(&m),
                selectable,
            },
        );
        Ok(())
    }
    pub fn browse(root: &Path, folder: &Path, cancel: &AtomicBool) -> Result<Self, String> {
        Self::browse_with_progress(root, folder, cancel, &mut |_| {})
    }

    pub fn browse_with_progress(
        root: &Path,
        folder: &Path,
        cancel: &AtomicBool,
        report: &mut dyn FnMut(Visit<'_>),
    ) -> Result<Self, String> {
        Self::browse_scoped(root, folder, cancel, report, Access::Full)
    }

    pub fn browse_scoped(
        root: &Path,
        folder: &Path,
        cancel: &AtomicBool,
        report: &mut dyn FnMut(Visit<'_>),
        access: Access,
    ) -> Result<Self, String> {
        access.check(folder)?;
        if !folder.starts_with(root) || within_package(folder) {
            return Err("Choose a folder outside a package.".into());
        }
        let mut view = Self::new(root, folder)?;
        let startup = (root == Path::new("/")).then(|| StartupDisk {
            system: view.root_id.0,
            data: local(Path::new("/System/Volumes/Data"))
                .ok()
                .map(|m| m.dev()),
        });
        if let Some(disk) = &startup {
            if !disk.allows(folder, view.folder_id.0) {
                return Err("Choose a folder on the startup disk.".into());
            }
            view.note =
                "Startup disk scan. Choose a specific folder to review items for Trash.".into();
        }
        let protected =
            protected(folder) || folder.components().any(|c| c.as_os_str() == "Library");
        view.access = access;
        report(Visit::Scope(folder));
        report(Visit::Folder(folder));
        let startup_root = startup.is_some() && folder == root;
        // A scoped overview starts at the selected roots. Never enumerate their siblings.
        let mut items_in_order = Vec::new();
        if let Some(paths) = view.access.roots().filter(|_| startup_root) {
            for path in paths {
                items_in_order.push(Ok((path, false)));
            }
        } else {
            for item in fs::read_dir(folder).map_err(|e| e.to_string())? {
                if cancel.load(Ordering::Relaxed) {
                    return Err("Scan stopped.".into());
                }
                items_in_order.push(item.map(|entry| {
                    (
                        entry.path(),
                        entry.file_type().is_ok_and(|t| t.is_symlink()),
                    )
                }));
            }
        }
        items_in_order.sort_by(|a, b| a.as_ref().ok().cmp(&b.as_ref().ok()));
        let total = startup_root.then_some(items_in_order.len());
        let mut builder = startup.as_ref().and_then(|_| catalog::Builder::new().ok());
        let mut index = FileIndex::default();
        for (handled, item) in items_in_order.into_iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Err("Scan stopped.".into());
            }
            if let Some(total) = total {
                report(Visit::Locations {
                    folder,
                    handled,
                    total,
                });
            }
            report(Visit::Entry(folder));
            let Ok((path, linked)) = item else {
                report(Visit::Skipped);
                record_skip(&mut view.skipped, &mut view.omitted, folder);
                continue;
            };
            if path.to_str().is_none() {
                report(Visit::Skipped);
                record_skip(&mut view.skipped, &mut view.omitted, folder);
                continue;
            }
            if linked {
                report(Visit::Skipped);
                view.links += 1;
                continue;
            }
            let scoped_root = startup_root
                && matches!(view.access, Access::Limited | Access::Custom(_));
            // Saved paths may now be mount points. Check device before opening a directory.
            let metadata = local(&path).ok().filter(|m| {
                startup.as_ref().map_or(m.dev() == view.folder_id.0, |disk| {
                    disk.allows(&path, m.dev())
                })
            });
            let Some(m) = metadata.filter(|_| {
                !scoped_root || (view.access.check(&path).is_ok()
                    && !within_package(&path)
                    && fs::read_dir(&path).is_ok())
            }) else {
                if scoped_root && matches!(view.access, Access::Custom(_)) {
                    view.unavailable_roots.push(path.clone());
                }
                report(Visit::Skipped);
                record_skip(&mut view.skipped, &mut view.omitted, &path);
                continue;
            };
            let kind = if m.is_dir() && package(&path) {
                Kind::Package
            } else if startup.is_none() && m.is_dir() && !protected && build_output(&path, root) {
                Kind::Build
            } else if m.is_dir() {
                Kind::Folder
            } else if m.is_file() {
                Kind::File
            } else {
                report(Visit::Skipped);
                record_skip(&mut view.skipped, &mut view.omitted, &path);
                continue;
            };
            let allowed = startup.is_none() && !protected && !self::protected(&path);
            if scoped_root {
                report(Visit::Scope(&path));
            }
            if view
                .add_in_scope(
                    path.clone(),
                    kind,
                    cancel,
                    allowed,
                    startup.as_ref(),
                    report,
                    Some(&mut index),
                    builder.as_mut(),
                    true,
                )
                .is_err()
            {
                report(Visit::Skipped);
                record_skip(&mut view.skipped, &mut view.omitted, &path);
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Scan stopped.".into());
        }
        if let Some(total) = total {
            report(Visit::Locations {
                folder,
                handled: total,
                total,
            });
        }
        view.catalog = builder.and_then(catalog::Builder::finish);
        if startup.is_some() && view.catalog.is_none() {
            view.note = "Folder index unavailable. Opening a folder may require scanning it again.".into();
        }
        view.file_types = Some(index.finish());
        Ok(view.finish_scan())
    }
    #[cfg(test)]
    pub fn navigate(&self, path: &Path, cancel: &AtomicBool) -> Result<Self, String> {
        self.navigate_with_progress(path, cancel, &mut |_| {})
    }

    pub fn navigate_with_progress(
        &self,
        path: &Path,
        cancel: &AtomicBool,
        report: &mut dyn FnMut(Visit<'_>),
    ) -> Result<Self, String> {
        self.check_destination(path)?;
        Self::browse_scoped(&self.root, path, cancel, report, self.access.clone())
    }
    pub fn check_destination(&self, path: &Path) -> Result<(), String> {
        if self.saved_at.is_some() {
            if self.folder.starts_with(path) || self.entries.get(path).is_some_and(|e| e.kind == Kind::Folder) {
                return Ok(());
            }
            return Err("Choose a saved folder.".into());
        }
        self.access.check(path)?;
        if self.app_id.is_some()
            || key(&local(&self.root)?) != self.root_id
            || key(&local(&self.folder)?) != self.folder_id
        {
            return Err("Folder changed. Choose it again.".into());
        }
        let child = self.entries.get(path).is_some_and(|e| {
            matches!(e.kind, Kind::Folder | Kind::Build)
                && local(path).is_ok_and(|m| key(&m) == e.identity)
        });
        if !child
            && !(path == self.folder
                || self.folder.starts_with(path) && path.starts_with(&self.root))
        {
            return Err("Choose a displayed folder.".into());
        }
        if within_package(path) {
            return Err("Choose a folder outside a package.".into());
        }
        Ok(())
    }
    pub fn current_folder_identity(&self) -> bool {
        self.saved_at.is_some() || local(&self.folder).is_ok_and(|m| key(&m) == self.folder_id)
    }
    pub fn park(&mut self) {
        self.retained.clear();
        self.retry_parents.clear();
    }
    // Category allocations count hard links once across all direct rows.
    pub fn matches_child_summary(&self, child: &Self) -> bool {
        self.entries.get(&child.folder).is_some_and(|row| {
            row.identity == child.folder_id
                && row.size.skipped == child.skipped
                && row.size.links == child.links
                && child.file_types.as_ref().is_some_and(|groups| {
                    row.size.bytes == groups.iter().map(|group| group.bytes).sum::<u64>()
                })
        })
    }
    pub fn same_listing(&self, other: &Self) -> bool {
        self.folder_id == other.folder_id
            && self.root_id == other.root_id
            && self.entries == other.entries
            && self.omitted == other.omitted
            && self.skipped == other.skipped
            && self.links == other.links
    }
    pub fn snapshot_units(&self) -> usize {
        self.entries
            .values()
            .map(|e| 1 + e.size.shared.len() + e.size.omitted.len())
            .sum::<usize>()
            + self.file_types.iter().flatten().map(Category::detail_count).sum::<usize>()
    }
    pub fn has_current_type_row(&self, item: &Path) -> bool {
        item.parent() == Some(self.folder.as_path())
            && self
                .entries
                .get(item)
                .is_some_and(|entry| self.saved_at.is_some() || local(item).is_ok_and(|m| key(&m) == entry.identity))
    }
    pub fn check_type_destination(&self, folder: &Path, item: &Path) -> Result<(), String> {
        if self.saved_at.is_some() {
            return (item.parent() == Some(folder) && folder.starts_with(&self.folder)
                && self.known_type_item(item)).then_some(()).ok_or("Choose a saved item.".into());
        }
        self.access.check(folder)?;
        if self.app_id.is_some()
            || !self.current_folder_identity()
            || key(&local(&self.root)?) != self.root_id
            || !self.known_type_item(item)
        {
            return Err("Item changed. Scan again to review its folder.".into());
        }
        if item.parent() != Some(folder)
            || !folder.starts_with(&self.folder)
            || within_package(folder)
            || !local(folder)?.is_dir()
        {
            return Err("Choose a displayed item's folder.".into());
        }
        Ok(())
    }
    pub fn application(
        app: &Path,
        library: Option<&Path>,
        cancel: &AtomicBool,
    ) -> Result<Self, String> {
        if app.extension().and_then(|s| s.to_str()) != Some("app")
            || app.parent().is_none_or(within_package)
        {
            return Err("Choose an application bundle.".into());
        }
        let identity = bundle_identifier(app)?;
        let id = identity.as_str();
        let mut view = Self::new(app, app)?;
        view.app_id = Some(id.into());
        view.add(app.into(), Kind::Bundle, cancel, true)?;
        let blocked = protected(app)
            || id.to_ascii_lowercase().starts_with("com.apple.")
            || id == "com.deviatech.spaceglance"
            || running(id)
            || view.entries[app].size.uninstaller
            || view.skipped > 0;
        if blocked {
            view.entries.get_mut(app).unwrap().selectable = false
        }
        view.note = if protected(app) || id.to_ascii_lowercase().starts_with("com.apple.") || id == "com.deviatech.spaceglance" {
            "Protected application. Use Finder to inspect the bundle."
        } else if running(id) {
            "Quit all running copies of this application, then scan again."
        } else if view.entries[app].size.uninstaller {
            "Found an uninstall-related item in this bundle. Check the publisher’s instructions and use its uninstaller."
        } else if view.skipped > 0 {
            "The bundle could only be partially inspected. Check permissions and scan again."
        } else {
            "Check the publisher’s uninstall instructions first. Other copies using this ID may share these files. Helpers, shared groups and other locations are outside this review."
        }.into();
        if let Some(dir) = library {
            if !dir.ends_with("Library")
                || protected(dir)
                || within_package(dir)
                || !local(dir)?.is_dir()
            {
                return Err("Choose the user Library folder.".into());
            }
            view.library = Some(dir.into());
            view.library_id = Some(key(&local(dir)?));
            for (category, name, kind) in [
                ("Caches", id.to_owned(), Kind::Cache),
                ("Preferences", format!("{id}.plist"), Kind::Preferences),
                ("Application Support", id.into(), Kind::Data),
                ("Containers", id.into(), Kind::Container),
            ] {
                let p = dir.join(category).join(name);
                match fs::symlink_metadata(&p) {
                    Ok(m)
                        if m.is_file() && kind == Kind::Preferences
                            || m.is_dir() && kind != Kind::Preferences =>
                    {
                        if view.add(p.clone(), kind, cancel, !blocked).is_err() {
                            record_skip(&mut view.skipped, &mut view.omitted, &p);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    _ => record_skip(&mut view.skipped, &mut view.omitted, &p),
                }
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Scan stopped.".into());
        }
        Ok(view.finish_scan())
    }
    pub fn same_application(&self) -> bool {
        self.app_id.as_ref().is_some_and(|id| {
            local(&self.root).is_ok_and(|m| key(&m) == self.root_id)
                && bundle_identifier(&self.root).as_ref() == Ok(id)
        })
    }
    fn owner_current(&self, report: &mut dyn FnMut(Visit<'_>)) -> bool {
        self.app_id.as_ref().is_some_and(|id| {
            !running(id)
                && bundle_identifier(&self.root).as_ref() == Ok(id)
                && self.entries.get(&self.root).is_some_and(|e| {
                    measure_for_transfer(&self.root, report).is_ok_and(|m| m == e.size)
                })
        })
    }
    pub fn bundle_present(&self) -> bool {
        self.entries.contains_key(&self.root)
    }
    #[cfg(test)]
    pub fn output(&self, session: u64) -> Value {
        self.output_page(session, &PageRequest::default())
    }

    pub fn output_page(&self, session: u64, page: &PageRequest) -> Value {
        let mut listing = self.listing(page);
        let file_types = self
            .file_types
            .as_ref()
            .map(|categories| categories.iter().map(Category::output).collect::<Vec<_>>());
        let output = json!({"unavailableRoots":self.unavailable_roots,"accessLabel":self.access.display_label(),"scanRoots":self.access.roots(),"session":session,"root":self.root,"folder":self.folder,"app":self.app_id,"bundlePresent":self.bundle_present(),"library":self.library,"rows":listing["rows"].take(),"paging":listing["paging"].take(),"skipped":self.skipped,"links":self.links,"omitted":self.omitted,"note":self.note,"fileTypes":file_types});
        output
    }
    pub fn known(&self, path: &Path) -> bool {
        self.entries.contains_key(path)
    }
    pub fn current_location(&self, path: &Path) -> bool {
        path == self.folder
            && (self.app_id.is_none() || self.bundle_present())
            && local(path).is_ok_and(|metadata| key(&metadata) == self.folder_id)
    }
    pub fn known_type_item(&self, path: &Path) -> bool {
        self.file_types.as_ref().is_some_and(|categories| {
            categories
                .iter()
                .any(|category| if self.saved_at.is_some() { category.contains(path) } else { category.contains_current(path) })
        })
    }
    pub fn saved_item_matches(&self, path: &Path) -> bool {
        if path == self.folder { return self.current_location(path); }
        if let Some(entry) = self.entries.get(path) {
            return local(path).is_ok_and(|m| key(&m) == entry.identity);
        }
        self.file_types.iter().flatten().any(|group| group.contains_current(path))
    }
    pub fn keep_picks(&mut self, old: &Self, paths: &[PathBuf]) -> Result<(), String> {
        if self.root != old.root
            || self.root_id != old.root_id
            || self.app_id != old.app_id
            || self.library_id != old.library_id
        {
            return Err("The review scope changed. Choose the folder again.".into());
        }
        old.selection(paths)?;
        self.retry_parents.clone_from(&old.retry_parents);
        for path in paths {
            let (entry, parent) = old.reviewed(path).ok_or("Selection is unavailable.")?;
            self.retained.insert(path.clone(), (entry.clone(), parent));
        }
        Ok(())
    }
    pub fn review_failure(&self, path: &Path, cancel: &AtomicBool) -> Result<Self, String> {
        let parent_id = self
            .retry_parents
            .get(path)
            .ok_or("Choose a failed move from this review.")?;
        let mut next = if self.app_id.is_some() {
            if !self.same_application() {
                return Err("Application identity changed. Choose it again.".into());
            }
            Self::application(&self.root, self.library.as_deref(), cancel)?
        } else {
            let parent = path.parent().ok_or("Missing parent.")?;
            if !parent.starts_with(&self.root)
                || key(&local(&self.root)?) != self.root_id
                || key(&local(parent)?) != *parent_id
            {
                return Err("The original folder is unavailable. Choose a folder again.".into());
            }
            Self::browse(&self.root, parent, cancel)?
        };
        next.retry_parents.clone_from(&self.retry_parents);
        Ok(next)
    }
    fn reviewed(&self, path: &Path) -> Option<(&Entry, Key)> {
        self.retained
            .get(path)
            .map(|(entry, parent)| (entry, *parent))
            .or_else(|| self.entries.get(path).map(|entry| (entry, self.folder_id)))
    }
    pub fn update_selection(&mut self, paths: &[PathBuf]) -> Result<u64, String> {
        let bytes = self.selection(paths)?;
        let selected: HashSet<_> = paths.iter().collect();
        self.retained.retain(|p, _| selected.contains(p));
        Ok(bytes)
    }
    pub fn selection(&self, paths: &[PathBuf]) -> Result<u64, String> {
        let mut seen = HashSet::new();
        let unique: HashSet<_> = paths.iter().map(PathBuf::as_path).collect();
        if unique.len() != paths.len() {
            return Err("Repeated selection.".into());
        }
        let mut bytes = 0;
        for p in paths {
            let e = self
                .reviewed(p)
                .map(|(e, _)| e)
                .filter(|e| e.selectable)
                .ok_or("Selection is unavailable. Review again.")?;
            if p.ancestors().skip(1).any(|a| unique.contains(a)) {
                return Err("Overlapping selection.".into());
            }
            bytes += e.size.bytes;
            for (k, v) in &e.size.shared {
                if !seen.insert(*k) {
                    bytes -= v
                }
            }
        }
        Ok(bytes)
    }
    pub fn transfer(
        &mut self,
        paths: Vec<PathBuf>,
        trash: impl FnMut(&Path) -> Result<(), String>,
    ) -> Result<Value, String> {
        self.transfer_with_progress(paths, trash, &mut |_| {})
    }

    fn transfer_with_progress(
        &mut self,
        mut paths: Vec<PathBuf>,
        mut trash: impl FnMut(&Path) -> Result<(), String>,
        report: &mut dyn FnMut(Visit<'_>),
    ) -> Result<Value, String> {
        self.selection(&paths)?;
        paths.sort_by_key(|p| p == &self.root);
        let mut results = Vec::new();
        let mut moved = Vec::new();
        let mut retry_parents = BTreeMap::new();
        let mut failed = false;
        for p in paths {
            let (e, parent_id) = self.reviewed(&p).ok_or("Selection is unavailable.")?;
            let is_app_bundle = self.app_id.is_some() && p == self.root;
            let checked = (|| {
                if p == self.root && failed {
                    return Err("Bundle kept so you can review the remaining files again.".into());
                }
                if let Some(dir) = self.library.as_ref().filter(|_| p != self.root) {
                    if Some(key(&local(dir)?)) != self.library_id {
                        return Err("Library changed. Choose it again.".into());
                    }
                }
                let parent = p.parent().ok_or("Missing parent.")?;
                let parent_before = key(&local(parent)?);
                if within_package(parent) {
                    return Err("This location is inside a package. Review it in Finder.".into());
                }
                if is_app_bundle
                    && !self.entries.get(&p).is_some_and(|current| {
                        current.selectable && current.identity == e.identity && current.size == e.size
                    })
                {
                    return Err("Changed since review. Scan again before moving.".into());
                }
                if self.app_id.is_some() && !self.owner_current(report) {
                    return Err("Application changed or is running. Choose it again.".into());
                }
                if key(&local(&self.root)?) != self.root_id
                    || (self.app_id.is_none() && parent_before != parent_id)
                    || (e.kind == Kind::Build && !build_output(&p, &self.root))
                    // owner_current already measured the reviewed bundle.
                    || (!is_app_bundle && measure_for_transfer(&p, report)? != e.size)
                {
                    return Err("Changed since review. Scan again before moving.".into());
                }
                if key(&local(&p)?) != e.identity
                    || key(&local(parent)?) != parent_before
                    || key(&local(&self.root)?) != self.root_id
                    || self.app_id.as_deref().is_some_and(running)
                {
                    return Err("Changed since review or application is running. Review again.".into());
                }
                trash(&p)
            })();
            if checked.is_ok() {
                moved.push(p.clone())
            } else {
                failed = true;
                retry_parents.insert(p.clone(), parent_id);
            }
            let in_place = checked.is_err() && local(&p).is_ok_and(|m| key(&m) == e.identity);
            results.push(
                json!({"path":p,"error":checked.err(),"bytes":e.size.bytes,"inPlace":in_place}),
            );
        }
        let bytes = self.selection(&moved)?;
        let rebuild =
            self.app_id.is_none() && moved.iter().any(|p| p.parent() != Some(&self.folder));
        for p in &moved {
            self.entries.remove(p);
        }
        self.retained.clear();
        if !moved.is_empty() {
            self.file_types = None;
        }
        if rebuild {
            // Moving a pick from another level can change a visible aggregate or remove this folder.
            let folder = if local(&self.folder).is_ok_and(|m| key(&m) == self.folder_id) {
                &self.folder
            } else {
                &self.root
            };
            let refreshed = local(&self.root)
                .ok()
                .filter(|m| key(m) == self.root_id)
                .and_then(|_| Self::browse(&self.root, folder, &AtomicBool::new(false)).ok());
            if let Some(view) = refreshed {
                *self = view;
            } else {
                self.entries.clear();
                self.note =
                    "The folder is unavailable. Choose it again to see current sizes.".into();
            }
        }
        if self.app_id.is_some() && !self.bundle_present() {
            self.note = "Bundle moved. Unselected Library items are listed below. Shared groups and external helpers were outside this review.".into();
            for entry in self.entries.values_mut() {
                entry.selectable = false
            }
        }
        self.retry_parents = retry_parents;
        Ok(json!({"results":results,"count":moved.len(),"bytes":bytes}))
    }
}

#[cfg(test)]
mod tests;
