mod engine;
use engine::View;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use trash::macos::{DeleteMethod, TrashContextExtMacos};

#[derive(Default)]
struct State {
    view: Mutex<(u64, Option<View>)>,
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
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

#[tauri::command]
async fn run_scan(
    app: AppHandle,
    mode: String,
    session: u64,
    path: Option<PathBuf>,
    request: String,
    preserve: Option<Vec<PathBuf>>,
) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.lock()?;
        let cancel = Arc::new(AtomicBool::new(false));
        *state.active.lock().unwrap() = Some((request.clone(), cancel.clone()));
        let result = (|| {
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
                    Some(picked)
                }
                _ => None,
            };
            let _ = app.emit("scan-started", &request);
            let mut last_update: Option<Instant> = None;
            let mut report_folder = |folder: &Path| {
                let now = Instant::now();
                if last_update
                    .is_none_or(|last| now.duration_since(last) >= Duration::from_millis(150))
                {
                    last_update = Some(now);
                    let _ = app.emit(
                        "scan-folder",
                        json!({
                            "request": request,
                            "path": folder.to_string_lossy(),
                        }),
                    );
                }
            };
            let view = match (mode.as_str(), selected) {
                ("mac", None) => {
                    let root = Path::new("/");
                    View::browse_with_progress(root, root, &cancel, &mut report_folder)?
                }
                ("folder", Some(p)) => {
                    View::browse_with_progress(&p, &p, &cancel, &mut report_folder)?
                }
                ("app", Some(p)) => View::application(&p, None, &cancel)?,
                ("library", Some(p)) => {
                    let old = checked(&mut slot, session)?;
                    if !old.same_application() {
                        return Err("Application identity changed. Choose it again.".into());
                    }
                    View::application(&old.root, Some(&p), &cancel)?
                }
                ("browse", None) => {
                    let old = checked(&mut slot, session)?;
                    let mut next = old.navigate_with_progress(
                        &path.ok_or("Missing folder.")?,
                        &cancel,
                        &mut report_folder,
                    )?;
                    next.keep_picks(old, preserve.as_deref().unwrap_or_default())?;
                    next
                }
                ("refresh", None) => {
                    let old = checked(&mut slot, session)?;
                    if old.app_id.is_some() {
                        View::application(&old.root, old.library.as_deref(), &cancel)?
                    } else {
                        old.navigate_with_progress(&old.folder, &cancel, &mut report_folder)?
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
            if cancel.load(Ordering::Relaxed) {
                return Err("Scan stopped.".into());
            }
            let mut output = view.output(slot.0 + 1);
            if mode == "retry" {
                output["selectedBytes"] =
                    json!(view.selection(preserve.as_deref().unwrap_or_default())?);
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
fn stop_scan(state: tauri::State<'_, State>, request: String) {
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
    if !checked(&mut *state.lock()?, session)?.known(&path) {
        return Err("Choose a displayed item.".into());
    }
    if Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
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
        let mut context = trash::TrashContext::new();
        context.set_delete_method(DeleteMethod::NsFileManager);
        let receipt = view.transfer(paths, |p| context.delete(p).map_err(|e| e.to_string()))?;
        slot.0 += 1;
        Ok(json!({"receipt":receipt,"view":slot.1.as_ref().unwrap().output(slot.0)}))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(State::default())
        .invoke_handler(tauri::generate_handler![
            run_scan,
            stop_scan,
            reveal_in_finder,
            selection_bytes,
            trash_paths
        ])
        .run(tauri::generate_context!())
        .expect("error while running SpaceGlance");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_session_cannot_access_new_results() {
        let mut state = (7, None);
        assert!(checked(&mut state, 6)
            .err()
            .unwrap()
            .contains("current scan"));
        assert!(checked(&mut state, 7).is_err());
    }
}
