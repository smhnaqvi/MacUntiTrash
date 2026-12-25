// Only the native Firebase listener may authorize a session. A webview response
// (including an OAuth redirect) is never evidence of authentication.
use super::*;
use std::sync::atomic::AtomicU64;

static SESSION: AtomicBool = AtomicBool::new(false);
static CHANGING: AtomicBool = AtomicBool::new(false);
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn allowed() -> bool {
    SESSION.load(Ordering::Acquire) && native::allowed()
}

pub fn require() -> Result<(), String> {
    allowed()
        .then_some(())
        .ok_or_else(|| "Sign in to SpaceGlance.".into())
}

pub fn permitted(command: &str) -> bool {
    matches!(command, "account" | "stop_scan") || allowed()
}

fn retire(app: &AppHandle) {
    SESSION.store(false, Ordering::Release);
    GENERATION.fetch_add(1, Ordering::AcqRel);
    let state = app.state::<State>();
    if let Some((_, cancel)) = state.active.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::Release);
    }
    // A running scan may hold the view while waiting for a native picker.
    // Never wait on that lock on the AppKit thread.
    let mut slot = state.view.lock().unwrap();
    state.navigation.lock().unwrap().invalidate();
    slot.0 += 1;
    slot.1 = None;
}

pub fn generation() -> u64 {
    GENERATION.load(Ordering::Acquire)
}

struct Request;
impl Drop for Request {
    fn drop(&mut self) {
        CHANGING.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn account(app: AppHandle, action: String) -> Result<Value, String> {
    if !matches!(
        action.as_str(),
        "restore" | "status" | "alertsOn" | "alertsOff" | "google" | "apple" | "signOut" | "delete"
    ) {
        return Err("Unknown account action.".into());
    }
    if matches!(action.as_str(), "alertsOn" | "alertsOff") {
        require()?;
    }
    if CHANGING.swap(true, Ordering::AcqRel) {
        return Err("busy".into());
    }
    let request = Request;
    tauri::async_runtime::spawn_blocking(move || {
        let _request = request;
        if matches!(action.as_str(), "signOut" | "delete") {
            retire(&app);
        } else if matches!(action.as_str(), "google" | "apple") && allowed() {
            return Err("Already signed in.".into());
        }
        let mut result = native::request(&app, &action)?;
        let authenticated = native::allowed() && result["signedIn"] == true;
        if !authenticated && SESSION.load(Ordering::Acquire) {
            retire(&app);
        }
        SESSION.store(authenticated, Ordering::Release);
        result["signedIn"] = json!(authenticated);
        Ok(result)
    })
    .await
    .map_err(|_| "Account request interrupted.".to_string())?
}

pub use native::open_url;

#[cfg(spaceglance_auth)]
mod native {
    use super::*;
    use std::ffi::{c_char, CStr};
    use std::sync::mpsc::{channel, Sender};

    extern "C" {
        fn sg_auth_allowed() -> i32;
        fn sg_auth_request(action: *const c_char, callback: extern "C" fn(*const c_char));
        fn sg_auth_open_url(url: *const c_char);
    }

    // One outstanding request at a time. Swift calls back once, and retains
    // ownership of the UTF-8 string for the duration of this call.
    static REPLY: Mutex<Option<Sender<Value>>> = Mutex::new(None);
    extern "C" fn complete(ptr: *const c_char) {
        let value = if ptr.is_null() {
            None
        } else {
            serde_json::from_slice::<Value>(unsafe { CStr::from_ptr(ptr) }.to_bytes()).ok()
        };
        if let Some(tx) = REPLY.lock().unwrap().take() {
            let _ = tx.send(
                value
                    .filter(Value::is_object)
                    .unwrap_or_else(|| json!({"signedIn":false,"error":"failed"})),
            );
        }
    }
    pub fn allowed() -> bool {
        unsafe { sg_auth_allowed() == 1 }
    }
    pub fn request(app: &AppHandle, action: &str) -> Result<Value, String> {
        let action = CString::new(action).map_err(|_| "Invalid action")?;
        let (tx, rx) = channel();
        app.run_on_main_thread(move || {
            *REPLY.lock().unwrap() = Some(tx);
            unsafe { sg_auth_request(action.as_ptr(), complete) }
        })
        .map_err(|_| "Cannot reach authentication service.")?;
        rx.recv().map_err(|_| "Authentication interrupted.".into())
    }
    pub fn open_url(url: &tauri::Url) {
        if url.scheme() == env!("SPACEGLANCE_GOOGLE_SCHEME") {
            if let Ok(text) = CString::new(url.as_str()) {
                unsafe { sg_auth_open_url(text.as_ptr()) }
            }
        }
    }
}

#[cfg(not(spaceglance_auth))]
mod native {
    use super::*;
    pub fn allowed() -> bool {
        false
    }
    pub fn open_url(_: &tauri::Url) {}
    pub fn request(_: &AppHandle, _: &str) -> Result<Value, String> {
        Ok(json!({"signedIn":false,"error":"unavailable"}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_out_denies_all_data_commands_including_unknown_ones() {
        for command in [
            "run_scan",
            "startup_volume",
            "scan_history",
            "restore_scan",
            "save_scan",
            "trash_paths",
            "open_disk_access",
            "reveal_in_finder",
            "choose_scan_folders",
            "selection_bytes",
            "prepare_folder",
            "folder_page",
            "activate_folder",
            "validate_type_item",
            "new_command",
        ] {
            assert!(!permitted(command), "{command}");
        }
        assert!(permitted("stop_scan") && permitted("account"));
        assert!(require().is_err());
    }
}
