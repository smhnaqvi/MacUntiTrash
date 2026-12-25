mod auth;
mod engine;
mod history;
mod navigation;
use engine::{Access, View, Visit};
use navigation::{Navigation, Preparation};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard,
};
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};
use trash::macos::{DeleteMethod, TrashContextExtMacos};

#[derive(Default)]
struct State {
    view: Mutex<(u64, Option<View>)>,
    navigation: Mutex<Navigation>,
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
    confirming_exit: AtomicBool,
    exiting: AtomicBool,
}
impl State {
    fn lock(&self) -> Result<MutexGuard<'_, (u64, Option<View>)>, String> {
        self.view
            .try_lock()
            .map_err(|_| "Another operation is in progress.".into())
    }
}
fn checked(state: &mut (u64, Option<View>), session: u64) -> Result<&mut View, String> {
    if state.0 != session {
        return Err("Review the current scan before continuing.".into());
    }
    state
        .1
        .as_mut()
        .ok_or("Choose a folder or application.".into())
}

fn volume_breakdown(
    blocks: u64,
    free: u64,
    available: u64,
    block_size: u64,
) -> Result<(u64, u64, u64), String> {
    if blocks == 0 || block_size == 0 || free > blocks || available > free {
        return Err("Inconsistent volume information".into());
    }
    let bytes = |count: u64| {
        count
            .checked_mul(block_size)
            .ok_or_else(|| "Volume size exceeds supported range".to_string())
    };
    Ok((bytes(blocks)?, bytes(blocks - free)?, bytes(available)?))
}

fn read_volume_stats(root: &Path) -> Result<(u64, u64, u64), String> {
    let path = CString::new(root.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and stats points to writable memory.
    if unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    // SAFETY: statvfs returned success and initialized stats.
    let stats = unsafe { stats.assume_init() };
    volume_breakdown(
        stats.f_blocks as u64,
        stats.f_bfree as u64,
        stats.f_bavail as u64,
        stats.f_frsize as u64,
    )
}

fn volume_snapshot(folder: &Path) -> Value {
    let data = Path::new("/System/Volumes/Data");
    let path = if folder == Path::new("/") && data.is_dir() {
        data
    } else {
        folder
    };
    read_volume_stats(path).ok().map_or(
        Value::Null,
        |(total, used, available)| json!({"total": total, "used": used, "available": available}),
    )
}

#[tauri::command]
fn startup_volume() -> Value {
    let mut snapshot = volume_snapshot(Path::new("/"));
    let mut name = [0u8; 1024];
    // SAFETY: the helper writes a NUL-terminated name within the supplied buffer.
    if snapshot.is_object() && unsafe { sg_startup_name(name.as_mut_ptr().cast(), name.len()) } {
        if let Ok(value) = std::ffi::CStr::from_bytes_until_nul(&name) {
            snapshot["name"] = json!(value.to_string_lossy());
        }
    }
    snapshot
}

fn output_with_volume(view: &mut View, session: u64) -> Value {
    output_with_page(view, session, &Default::default())
}

fn output_with_page(view: &mut View, session:u64, page:&engine::PageRequest) -> Value {
    let mut output = view.output_page(session,page);
    if view.app_id.is_some() && view.bundle_present() {
        if let Some(path) = view.root.to_str().and_then(|s| CString::new(s).ok()) {
            let mut buffer = vec![0u8; 65536];
            // SAFETY: path is UTF-8 and NUL-terminated. AppKit copies at most buffer.len() bytes.
            if unsafe { sg_app_icon(path.as_ptr(), buffer.as_mut_ptr().cast(), buffer.len()) } {
                if let Ok(png) = std::ffi::CStr::from_bytes_until_nul(&buffer) {
                    output["appIcon"] = json!(png.to_string_lossy());
                }
            }
        }
    }
    if let Some(stamp) = view.saved_at {
        output["savedAt"] = json!(stamp);
    } else if view.startup_scan.is_some() && view.catalog.is_some() {
        output["canSave"] = json!(true);
    }
    if let Some(summary) = &view.startup_scan {
        output["scanSummary"] = summary.clone();
    }
    if let Some(stamp) = view.captured_at {
        output["capturedAt"] = json!(stamp);
    }
    if view.app_id.is_none() {
        let volume = view
            .volume_snapshot
            .get_or_insert_with(|| volume_snapshot(&view.folder));
        output["volume"] = volume.clone();
    }
    output
}

#[derive(Default)]
struct ScanActivity {
    examined: u64,
    skipped: u64,
    allocated: u64,
    shared_files: HashSet<(u64, u64)>,
    measured: u64,
    scope: PathBuf,
    groups: Vec<ScanGroup>,
    handled: usize,
    locations: Option<usize>,
}

struct ScanGroup {
    path: PathBuf,
    start: u64,
    project: bool,
}

#[derive(serde::Serialize)]
struct GroupProgress<'a> {
    path: &'a Path,
    allocated: u64,
}

impl ScanActivity {
    fn leave_groups(&mut self, folder: &Path) {
        while self.groups.last().is_some_and(|group| !folder.starts_with(&group.path)) {
            self.groups.pop();
        }
    }

    fn open_folder(&mut self, folder: &Path) {
        self.leave_groups(folder);
        if folder == Path::new("/") || !folder.starts_with(&self.scope) || folder.to_str().is_none()
            || self.groups.last().is_some_and(|group| group.path == folder)
        {
            return;
        }
        let parent = folder.parent().filter(|parent| parent.starts_with(&self.scope));
        let project = parent
            .and_then(Path::file_name)
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("Projects"));
        if !project && self.groups.last().is_some_and(|group| group.project) {
            return;
        }
        let user_branch = parent.and_then(Path::parent) == Some(Path::new("/Users"));
        let application = folder.starts_with("/Applications")
            && folder.extension().and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("app"));
        if self.groups.is_empty() || project || user_branch || application {
            // The walk visits each subtree contiguously. Its starting counter
            // also lets an outer group resume with its own total after a child.
            self.groups.push(ScanGroup { path: folder.to_owned(), start: self.measured, project });
        }
    }

    fn group(&self) -> Option<GroupProgress<'_>> {
        self.groups.last().map(|group| GroupProgress {
            path: &group.path,
            allocated: self.measured - group.start,
        })
    }

    fn observe<'a>(&mut self, visit: Visit<'a>) -> Option<&'a Path> {
        match visit {
            Visit::Scope(folder) => {
                self.scope = folder.to_owned();
                self.groups.clear();
                None
            }
            Visit::Folder(folder) => {
                self.open_folder(folder);
                (folder != Path::new("/")).then_some(folder)
            }
            Visit::Entry(folder) => {
                self.leave_groups(folder);
                self.examined += 1;
                Some(folder)
            }
            Visit::Skipped => {
                self.skipped += 1;
                None
            }
            Visit::FileAllocation { bytes, shared, startup } => {
                if shared.is_none_or(|key| self.shared_files.insert(key)) {
                    self.measured += bytes;
                    if startup {
                        self.allocated += bytes;
                    }
                }
                None
            }
            Visit::Locations {
                folder,
                handled,
                total,
            } => {
                self.leave_groups(folder);
                self.handled = handled;
                self.locations = Some(total);
                Some(folder)
            }
        }
    }
}

fn navigation_trace(event: &str, request: u64, walked: usize, entries: u64, directories: usize) {
    if cfg!(debug_assertions) && std::env::var_os("SPACEGLANCE_NAV_TRACE").is_some() {
        eprintln!(
            "spaceglance_nav event={event} request={request} walks={walked} entries={entries} read_dirs={directories}"
        );
    }
}

#[tauri::command]
fn open_disk_access() -> Result<(), String> {
    Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        .status()
        .ok()
        .filter(|status| status.success())
        .map(|_| ())
        .ok_or_else(|| "Open System Settings → Privacy & Security → Full Disk Access.".into())
}

#[tauri::command]
async fn choose_scan_folders(app: AppHandle) -> Result<Option<Vec<PathBuf>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(files) = app
            .dialog()
            .file()
            .set_title("Choose folders for Scan Mac")
            .blocking_pick_folders()
        else {
            return Ok(None);
        };
        let paths = files
            .into_iter()
            .map(|file| file.into_path().map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Access::custom(paths)?.roots())
    })
    .await
    .map_err(|e| e.to_string())?
}

// Match View::review_failure: application reviews recheck the bundle,
// while a failed file may be from a different folder in the same review.
fn retry_scope<'a>(item: Option<&'a Path>, app_root: Option<&'a Path>) -> Option<&'a Path> {
    app_root.or_else(|| item.and_then(Path::parent))
}

#[tauri::command]
async fn run_scan(
    app: AppHandle,
    mode: String,
    session: u64,
    path: Option<PathBuf>,
    request: String,
    preserve: Option<Vec<PathBuf>>,
    access: Option<String>,
    folders: Option<Vec<PathBuf>>,
) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        auth::require()?;
        let generation = auth::generation();
        let trace_id = request.parse().unwrap_or_default();
        navigation_trace("run_scan", trace_id, 0, 0, 0);
        let state = app.state::<State>();
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut active = state.active.lock().unwrap();
            if active.is_some() || state.exiting.load(Ordering::Acquire) {
                return Err("Another scan is in progress.".into());
            }
            *active = Some((request.clone(), cancel.clone()));
        }
        let result = (|| {
            // Let an in-flight preparation release the view before replacing its scope.
            let mut slot = state.view.lock().unwrap();
            state.navigation.lock().unwrap().cancel();
            let policy = if mode == "mac" {
                let access = Access::parse(access.as_deref(), folders.unwrap_or_default())?;
                let Some(policy) = access.authorize_scan()? else { return Ok(None) };
                Some(policy)
            } else {
                None
            };
            let selected = match mode.as_str() {
                "folder" | "library" | "app" => {
                    let dialog = app.dialog().file();
                    let result = if mode == "app" {
                        dialog
                            .set_title("Choose an application to review")
                            .add_filter("Application", &["app"])
                            .blocking_pick_file()
                    } else {
                        dialog
                            .set_title(if mode == "library" {
                                "Choose the user Library to check for exact matches"
                            } else {
                                "Choose a folder to explore"
                            })
                            .blocking_pick_folder()
                    };
                    let Some(file) = result else { return Ok(None) };
                    let picked = file.into_path().map_err(|e| e.to_string())?;
                    if std::fs::symlink_metadata(&picked)
                        .map_err(|e| e.to_string())?
                        .is_symlink()
                    {
                        return Err("Choose the original item.".into());
                    }
                    let picked = picked.canonicalize().map_err(|e| e.to_string())?;
                    if picked == Path::new("/") {
                        return Err("Use Scan Mac to choose startup disk access.".into());
                    }
                    Some(picked)
                }
                _ => None,
            };
            if generation != auth::generation() || cancel.load(Ordering::Acquire) {
                return Err("Scan stopped.".into());
            }
            auth::require()?;
            let startup_scan = mode == "mac"
                || (mode == "refresh" && checked(&mut slot, session)?.folder == Path::new("/"));
            let started = Instant::now();
            let volume = startup_scan.then(|| volume_snapshot(Path::new("/")));
            let scope = selected.as_deref().or_else(|| match mode.as_str() {
                "refresh" => slot.1.as_ref().map(|view| view.folder.as_path()),
                "retry" => slot.1.as_ref().and_then(|view| {
                    retry_scope(path.as_deref(), view.app_id.as_ref().map(|_| view.root.as_path()))
                }),
                _ => None,
            });
            let _ = app.emit(
                "scan-started",
                json!({"request": request, "volume": volume, "scope": scope}),
            );
            let mut activity = ScanActivity::default();
            let mut directories = 0;
            let mut last_update: Option<Instant> = None;
            let mut report = |visit: Visit<'_>| {
                if matches!(visit, Visit::Folder(_)) {
                    directories += 1;
                }
                let Some(folder) = activity.observe(visit) else { return };
                let now = Instant::now();
                if last_update
                    .is_none_or(|last| now.duration_since(last) >= Duration::from_millis(250))
                {
                    last_update = Some(now);
                    let _ = app.emit(
                        "scan-progress",
                        json!({
                            "request": request, "path": folder.to_string_lossy(),
                            "examined": activity.examined, "skipped": activity.skipped,
                            "allocated": activity.allocated, "handled": activity.handled, "locations": activity.locations,
                            "group": activity.group(),
                        }),
                    );
                }
            };
            let folder_walk = matches!(mode.as_str(), "mac" | "folder")
                || mode == "refresh" && checked(&mut slot, session)?.app_id.is_none();
            let mut view = match (mode.as_str(), selected) {
                ("mac", None) => {
                    let root = Path::new("/");
                    let policy = policy.ok_or("Choose Scan Mac access in Settings.")?;
                    View::browse_scoped(root, root, &cancel, &mut report, policy)?
                }
                ("folder", Some(p)) => View::browse_with_progress(&p, &p, &cancel, &mut report)?,
                ("app", Some(p)) => View::application(&p, None, &cancel)?,
                ("library", Some(p)) => {
                    let old = checked(&mut slot, session)?;
                    if !old.same_application() {
                        return Err("Application identity changed. Choose it again.".into());
                    }
                    View::application(&old.root, Some(&p), &cancel)?
                }
                ("refresh", None) => {
                    let old = checked(&mut slot, session)?;
                    if old.saved_at.is_some() { return Err("Run Scan Mac again to update saved results.".into()); }
                    if old.app_id.is_some() {
                        View::application(&old.root, old.library.as_deref(), &cancel)?
                    } else {
                        old.navigate_with_progress(&old.folder, &cancel, &mut report)?
                    }
                }
                ("retry", None) => {
                    let old = checked(&mut slot, session)?;
                    let mut next = old.review_failure(
                        &path.ok_or("Choose an item from the receipt.")?,
                        &cancel,
                    )?;
                    next.keep_picks(old, preserve.as_deref().unwrap_or_default())?;
                    next
                }
                _ => return Err("Unknown scan mode.".into()),
            };
            if folder_walk {
                navigation_trace("scan_result", trace_id, 1, activity.examined, directories);
            }
            if cancel.load(Ordering::Relaxed) {
                return Err("Scan stopped.".into());
            }
            auth::require()?;
            if startup_scan {
                view.startup_scan = Some(json!({
                    "completedAt": view.captured_at,
                    "examined": activity.examined, "seconds": started.elapsed().as_secs(),
                    "allocated": activity.allocated, "locations": activity.locations,
                }));
            }
            let mut output = output_with_volume(&mut view, slot.0 + 1);
            if mode == "retry" {
                output["selectedBytes"] =
                    json!(view.selection(preserve.as_deref().unwrap_or_default())?);
            }
            let mut navigation = state.navigation.lock().unwrap();
            if mode == "refresh" {
                let listing_changed = navigation.refresh(checked(&mut slot, session)?, &view);
                output["refreshListingChanged"] = json!(listing_changed);
            } else {
                navigation.invalidate();
            }
            slot.0 += 1;
            slot.1 = Some(view);
            Ok(Some(output))
        })();
        *state.active.lock().unwrap() = None;
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn validate_type_item(
    state: tauri::State<'_, State>,
    session: u64,
    type_item: PathBuf,
    focus_only: Option<bool>,
) -> Result<bool, String> {
    let mut slot = state.lock()?;
    let current = checked(&mut slot, session)?;
    if focus_only.unwrap_or_default() {
        return Ok(current.known_type_item(&type_item));
    }
    current.check_type_destination(&current.folder, &type_item)?;
    if !current.has_current_type_row(&type_item) {
        return Err("Item changed. Scan again to review its folder.".into());
    }
    Ok(true)
}

#[tauri::command]
async fn prepare_folder(
    app: AppHandle,
    session: u64,
    path: PathBuf,
    request: u64,
    reload: bool,
    type_item: Option<PathBuf>,
) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let (root, access, catalog, cancel) = {
            let mut slot = state.view.lock().unwrap();
            let current = checked(&mut slot, session)?;
            let saved = current.saved_at.is_some();
            if saved && reload { return Err("Run Scan Mac again to update saved results.".into()); }
            let mut navigation = state.navigation.lock().unwrap();
            let cancel = match navigation.begin(
                current, &path, request, reload, type_item.as_deref(),
            )? {
                Preparation::Cached => {
                    navigation_trace("cache_hit", request, 0, 0, 0);
                    return Ok("ready");
                }
                Preparation::ReloadRequired if saved => return Err("Folder unavailable in saved scan. Run Scan Mac again.".into()),
                Preparation::ReloadRequired => {
                    navigation_trace("reload_required", request, 0, 0, 0);
                    return Ok("reloadRequired");
                }
                Preparation::Load(cancel) => cancel,
            };
            let catalog = if reload { None } else { navigation.catalog(current, &path) };
            if saved && catalog.is_none() { return Err("Saved scan unavailable. Run Scan Mac again.".into()); }
            (current.root.clone(), current.access.clone(), catalog, cancel)
        };
        if let Some(index) = catalog {
            if let Some(next) = index.load(&path, access.clone(), &cancel)? {
                let mut slot = state.view.lock().unwrap();
                checked(&mut slot, session)?;
                state.navigation.lock().unwrap().finish_load(request, next)?;
                navigation_trace("index_hit", request, 0, 0, 0);
                return Ok("ready");
            }
            state.navigation.lock().unwrap().cancel_request(request);
            if index.is_saved() { return Err("Folder missing from saved scan. Run Scan Mac again.".into()); }
            navigation_trace("reload_required", request, 0, 0, 0);
            return Ok("reloadRequired");
        }
        let trace = cfg!(debug_assertions) && std::env::var_os("SPACEGLANCE_NAV_TRACE").is_some();
        let mut entries = 0;
        let mut directories = 0;
        let next = View::browse_scoped(
            &root,
            &path,
            &cancel,
            &mut |event| {
                if trace {
                    match event {
                        Visit::Entry(_) => entries += 1,
                        Visit::Folder(_) => directories += 1,
                        _ => {}
                    }
                }
            },
            access,
        );
        navigation_trace("cache_miss", request, 1, entries, directories);
        let next = next?;
        let mut slot = state.view.lock().unwrap();
        checked(&mut slot, session)?;
        state.navigation.lock().unwrap().finish_load(request, next)?;
        Ok("ready")
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn folder_page(app: AppHandle, session: u64, page: engine::PageRequest) -> Result<Value,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.view.lock().unwrap();
        let view = checked(&mut slot, session)?;
        if view.root != Path::new("/") || view.folder == view.root {
            return Err("Choose a scanned Mac folder.".into());
        }
        Ok(view.listing(&page))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn activate_folder(
    app: AppHandle,
    session: u64,
    path: PathBuf,
    request: u64,
    preserve: Vec<PathBuf>,
    type_item: Option<PathBuf>,
    restore_type_item: Option<PathBuf>,
    page: Option<engine::PageRequest>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.view.lock().unwrap();
        state.navigation.lock().unwrap().activate(
            checked(&mut slot, session)?,
            &path,
            request,
            &preserve,
            type_item.as_deref(),
        )?;
        slot.0 += 1;
        let session = slot.0;
        navigation_trace("activate", request, 0, 0, 0);
        let current = slot.1.as_mut().unwrap();
        let type_focus_valid = restore_type_item.as_deref().map(|item| current.known_type_item(item));
        let page = page.filter(|_| type_focus_valid != Some(false)).unwrap_or_default();
        let mut output = output_with_page(current, session, &page);
        if let Some(valid) = type_focus_valid {
            output["typeFocusValid"] = json!(valid);
        }
        Ok(output)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn stop_scan(state: tauri::State<'_, State>, request: String) {
    if let Ok(id) = request.parse() {
        state.navigation.lock().unwrap().cancel_request(id);
    }
    if let Some((id, cancel)) = state.active.lock().unwrap().as_ref() {
        if *id == request {
            cancel.store(true, Ordering::Relaxed)
        }
    }
}
#[tauri::command]
async fn reveal_in_finder(
    state: tauri::State<'_, State>,
    session: u64,
    path: PathBuf,
) -> Result<(), String> {
    {
        let mut slot = state.view.lock().map_err(|e| e.to_string())?;
        let view = checked(&mut slot, session)?;
        if view.saved_at.is_some() && !view.saved_item_matches(&path) {
            return Err("Item moved, changed or unavailable. Run Scan Mac again.".into());
        }
        let visible = if path == view.folder {
            view.current_location(&path)
        } else {
            view.known(&path) || view.known_type_item(&path)
        };
        if !visible {
            return Err("Choose a displayed item from the current scan.".into());
        }
    }
    auth::require()?;
    let mut finder = Command::new("/usr/bin/open");
    if path != Path::new("/") {
        finder.arg("-R");
    }
    if finder.arg(path)
        .status()
        .map_err(|e| e.to_string())?
        .success()
    {
        Ok(())
    } else {
        Err("Finder could not reveal this item.".into())
    }
}
#[tauri::command]
fn selection_bytes(
    state: tauri::State<'_, State>,
    session: u64,
    paths: Vec<PathBuf>,
) -> Result<u64, String> {
    checked(&mut *state.lock()?, session)?.update_selection(&paths)
}
#[tauri::command]
async fn trash_paths(app: AppHandle, session: u64, paths: Vec<PathBuf>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.lock()?;
        let view = checked(&mut slot, session)?;
        if view.saved_at.is_some() { return Err("Saved scans are read-only.".into()); }
        state.navigation.lock().unwrap().invalidate();
        let mut context = trash::TrashContext::new();
        context.set_delete_method(DeleteMethod::NsFileManager);
        let receipt = view.transfer(paths, |p| {
            auth::require()?;
            context.delete(p).map_err(|e| e.to_string())
        })?;
        view.volume_snapshot = None;
        slot.0 += 1;
        let session = slot.0;
        Ok(json!({"receipt":receipt,"view":output_with_volume(slot.1.as_mut().unwrap(), session)}))
    })
    .await
    .map_err(|e| e.to_string())?
}

extern "C" {
    fn sg_show_about();
    fn sg_startup_name(out: *mut libc::c_char, capacity: usize) -> bool;
    fn sg_app_icon(path: *const libc::c_char, out: *mut libc::c_char, capacity: usize) -> bool;
}

impl State {
    // Called only after an explicit confirmation. Check ownership and block
    // new scans under the same lock used to claim the native scan slot.
    fn accept_scan_exit(&self, original: &Arc<AtomicBool>) -> bool {
        let active = self.active.lock().unwrap();
        if let Some((_, current)) = active.as_ref() {
            if !Arc::ptr_eq(current, original) {
                return false;
            }
            current.store(true, Ordering::Relaxed);
        }
        self.exiting.store(true, Ordering::Release);
        true
    }
}

// Closing the single main window also exits the app. Keep the scan running
// unless the user explicitly accepts, and never stop a newer operation.
fn confirm_scan_exit(app: &AppHandle, closing: bool) -> bool {
    let state = app.state::<State>();
    let Some((_, cancel)) = state.active.lock().unwrap().clone() else {
        return false;
    };
    if state.confirming_exit.swap(true, Ordering::AcqRel) {
        return true;
    }
    let action = if closing { "Stop and Close" } else { "Stop and Quit" };
    let handle = app.clone();
    app.dialog()
        .message("The current scan will stop and its progress will be lost. Your files won’t change.")
        .title(if closing { "Close SpaceGlance?" } else { "Quit SpaceGlance?" })
        // A dismissed dialog maps to the last custom button. Both Return
        // (the first button) and Cancel must leave the scan untouched.
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "Keep Scanning".into(),
            action.into(),
            "Cancel".into(),
        ))
        .show_with_result(move |answer| {
            let state = handle.state::<State>();
            state.confirming_exit.store(false, Ordering::Release);
            if matches!(answer, MessageDialogResult::Custom(label) if label == action) {
                if state.accept_scan_exit(&cancel) {
                    handle.exit(0);
                } else {
                    // The old confirmation cannot authorize cancelling a new scan.
                    confirm_scan_exit(&handle, closing);
                }
            }
        });
    true
}

fn guard_commands(
    dispatch: impl Fn(tauri::ipc::Invoke) -> bool,
) -> impl Fn(tauri::ipc::Invoke) -> bool {
    move |invoke| {
        if invoke.message.webview_ref().label() != "main" || !auth::permitted(invoke.message.command()) {
            invoke.resolver.reject("Sign in to SpaceGlance.");
            return true;
        }
        dispatch(invoke)
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .menu(|app| {
            let menu = Menu::default(app)?;
            // Tauri puts About first in the macOS application menu.
            if let Some(MenuItemKind::Submenu(application)) = menu.items()?.first() {
                let about =
                    MenuItem::with_id(app, "about", "About SpaceGlance", true, None::<&str>)?;
                // The macOS default Quit item calls terminate: directly, bypassing
                // Tauri's close request. Route its shortcut through the same guard.
                application.remove_at(application.items()?.len() - 1)?;
                application.append(&MenuItem::with_id(
                    app, "quit", "Quit SpaceGlance", true, Some("CmdOrCtrl+Q"),
                )?)?;
                application.remove_at(0)?;
                application.prepend(&about)?;
                application.insert(
                    &MenuItem::with_id(
                        app,
                        "scan-settings",
                        "Settings…",
                        true,
                        Some("CmdOrCtrl+,"),
                    )?,
                    1,
                )?;
            }
            Ok(menu)
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if confirm_scan_exit(window.app_handle(), true) {
                    api.prevent_close();
                }
            }
        })
        .on_menu_event(|app, event| {
            if event.id() == "scan-settings" {
                let _ = app.emit("scan-settings", ());
            } else if event.id() == "quit" {
                if !confirm_scan_exit(app, false) {
                    app.exit(0);
                }
            } else if event.id() == "about" {
                // SAFETY: AppKit requires the main thread.
                let _ = app.run_on_main_thread(|| unsafe { sg_show_about() });
            }
        })
        .manage(State::default())
        .invoke_handler(guard_commands(tauri::generate_handler![
            auth::account,
            startup_volume,
            history::scan_history,
            history::save_scan,
            history::restore_scan,
            open_disk_access,
            choose_scan_folders,
            run_scan,
            validate_type_item,
            prepare_folder,
            activate_folder,
            folder_page,
            stop_scan,
            reveal_in_finder,
            selection_bytes,
            trash_paths
        ]))
        .build(tauri::generate_context!())
        .expect("error building SpaceGlance")
        .run(|_, event| {
            if let tauri::RunEvent::Opened { urls } = event {
                for url in urls { auth::open_url(&url); }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recheck_uses_the_failed_items_parent_or_application_root() {
        let item = Path::new("/Fixture/Other/failed.txt");
        assert_eq!(retry_scope(Some(item), None), Some(Path::new("/Fixture/Other")));
        let app = Path::new("/Fixture/Studio.app");
        assert_eq!(retry_scope(Some(item), Some(app)), Some(app));
        assert_eq!(retry_scope(None, None), None);
    }

    #[test]
    fn confirmed_exit_only_stops_the_original_scan() {
        let original = Arc::new(AtomicBool::new(false));
        let state = State::default();
        let newer = Arc::new(AtomicBool::new(false));
        *state.active.lock().unwrap() = Some(("new".into(), newer.clone()));
        assert!(!state.accept_scan_exit(&original));
        assert!(!newer.load(Ordering::Relaxed));
        assert!(!state.exiting.load(Ordering::Acquire));
        assert!(state.accept_scan_exit(&newer));
        assert!(newer.load(Ordering::Relaxed));
        assert!(state.exiting.load(Ordering::Acquire));
    }

    #[test]
    fn confirmed_exit_after_completion_needs_no_cancellation() {
        let original = Arc::new(AtomicBool::new(false));
        let state = State::default();
        assert!(state.accept_scan_exit(&original));
        assert!(state.exiting.load(Ordering::Acquire));
        assert!(!original.load(Ordering::Relaxed));
    }

    #[test]
    fn old_session_cannot_access_new_results() {
        let mut state = (7, None);
        assert!(checked(&mut state, 6)
            .err()
            .unwrap()
            .contains("current scan"));
        assert!(checked(&mut state, 7).is_err());
    }
    #[test]
    fn volume_stats_keep_unavailable_space_separate() {
        let (total, used, available) =
            volume_breakdown(239_362_496, 52_562_496, 11_360_000, 1024).unwrap();
        assert!(total > used + available);
        assert_eq!(total - used - available, 41_202_496 * 1024);
    }

    #[test]
    fn reads_volume_stats_for_a_local_folder() {
        let (total, used, available) = read_volume_stats(&std::env::temp_dir()).unwrap();
        assert!(total > 0 && used <= total && available <= total - used);
    }
}
