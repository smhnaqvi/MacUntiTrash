use super::*;
use engine::History;

fn store(app: &AppHandle) -> Result<History, String> {
    History::open(
        app.path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("Scan History"),
    )
}

#[tauri::command]
pub async fn scan_history(
    app: AppHandle,
    access: Option<String>,
    folders: Vec<PathBuf>,
    enabled: Option<bool>,
    clear: bool,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let policy = Access::parse(access.as_deref(), folders).ok();
        let state = app.state::<State>();
        // Release the SQLite handle as well as unlinking its file. Otherwise
        // the previous session would retain both the data and disk space.
        let mut slot = if clear || enabled == Some(false) {
            Some(state.lock()?)
        } else {
            None
        };
        auth::require()?;
        let history = store(&app)?;
        history.configure(enabled, clear)?;
        if let Some(ref mut slot) = slot {
            if slot.1.as_ref().is_some_and(|v| v.saved_at.is_some()) {
                state.navigation.lock().unwrap().invalidate();
                slot.1 = None;
                slot.0 += 1;
            }
        }
        Ok(history.status(policy.as_ref()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_scan(app: AppHandle, session: u64) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.lock()?;
        let view = checked(&mut slot, session)?;
        auth::require()?;
        let history = store(&app)?;
        history.save(view)?;
        Ok(history.status(Some(&view.access)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn restore_scan(
    app: AppHandle,
    access: String,
    folders: Vec<PathBuf>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let mut slot = state.lock()?;
        auth::require()?;
        let mut view = store(&app)?.restore(Access::parse(Some(&access), folders)?)?;
        state.navigation.lock().unwrap().invalidate();
        slot.0 += 1;
        let output = output_with_volume(&mut view, slot.0);
        slot.1 = Some(view);
        Ok(output)
    })
    .await
    .map_err(|e| e.to_string())?
}
