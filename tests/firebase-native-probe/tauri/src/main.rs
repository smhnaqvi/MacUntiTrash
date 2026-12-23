use serde_json::{json, Value};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::Mutex;
use tauri::{ActivationPolicy, AppHandle, Manager, State, WebviewWindow};

const SIGNED_OUT: i32 = 1;
const SIGNED_IN: i32 = 3;
const AUTHENTICATED: i32 = 0;
const NO_SESSION: i32 = 1;
const SDKS: [(&str, &str); 4] = [
    ("FirebaseAuth", "Firebase_FirebaseAuth"),
    ("FirebaseFirestore", "Firebase_FirebaseFirestore"),
    ("FirebaseRemoteConfig", "Firebase_FirebaseRemoteConfig"),
    ("GoogleSignIn", "GoogleSignIn_GoogleSignIn"),
];

extern "C" {
    fn probe_session_create() -> *mut c_void;
    fn probe_session_destroy(session: *mut c_void);
    fn probe_session_state(session: *mut c_void) -> i32;
    fn probe_session_restore_request(session: *mut c_void) -> u64;
    fn probe_session_complete(session: *mut c_void, request: u64, outcome: i32);
    fn probe_sdk_linkage() -> u32;
}

struct SwiftSession(NonNull<c_void>);

// Session.swift has no thread affinity. The fixture mutex serializes all access after setup.
unsafe impl Send for SwiftSession {}

impl SwiftSession {
    fn new(restored: bool) -> Self {
        let session = Self(NonNull::new(unsafe { probe_session_create() }).expect("Swift session"));
        let handle = session.0.as_ptr();
        let outcome = if restored { AUTHENTICATED } else { NO_SESSION };
        unsafe { probe_session_complete(handle, probe_session_restore_request(handle), outcome) };
        session
    }

    fn state(&self) -> i32 {
        unsafe { probe_session_state(self.0.as_ptr()) }
    }
}

impl Drop for SwiftSession {
    fn drop(&mut self) {
        unsafe { probe_session_destroy(self.0.as_ptr()) };
    }
}

struct Fixture {
    restored: bool,
    session: SwiftSession,
    requests: u32,
    sample_effects: u32,
}

#[tauri::command]
fn probe_status(app: AppHandle, fixture: State<'_, Mutex<Fixture>>) -> Result<Value, String> {
    let fixture = fixture.lock().map_err(|error| error.to_string())?;
    let sdk_mask = unsafe { probe_sdk_linkage() };
    let resources = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?;
    let mut linked = Vec::new();
    for (index, (name, bundle)) in SDKS.iter().enumerate() {
        if sdk_mask & (1 << index) == 0 {
            return Err(format!("{name} API missing"));
        }
        let manifest = resources
            .join(format!("{bundle}.bundle"))
            .join("Contents/Resources/PrivacyInfo.xcprivacy");
        if !manifest.is_file() {
            return Err(format!("{name} packaged resource missing"));
        }
        linked.push(*name);
    }
    let session = match fixture.session.state() {
        SIGNED_OUT => "signed_out",
        SIGNED_IN => "signed_in",
        other => return Err(format!("Unexpected Swift session state: {other}")),
    };
    Ok(json!({
        "fixture": if fixture.restored { "restored" } else { "locked" },
        "session": session,
        "sdks": linked,
    }))
}

#[tauri::command]
fn probe_operation(fixture: State<'_, Mutex<Fixture>>) -> Result<&'static str, &'static str> {
    let mut fixture = fixture.lock().map_err(|_| "fixture_unavailable")?;
    fixture.requests += 1;
    if fixture.session.state() != SIGNED_IN {
        return Err("sign_in_required");
    }
    fixture.sample_effects += 1;
    Ok("sample_complete")
}

#[tauri::command]
fn probe_finish(window: WebviewWindow, fixture: State<'_, Mutex<Fixture>>, error: Option<String>) {
    let app = window.app_handle();
    if let Some(error) = error {
        eprintln!("FAIL WebView assertion: {error}");
        app.exit(1);
        return;
    }
    let fixture = fixture.lock().expect("fixture lock");
    let expected_effects = u32::from(fixture.restored);
    if !matches!(window.is_visible(), Ok(false))
        || fixture.requests != 1
        || fixture.sample_effects != expected_effects
    {
        eprintln!("FAIL native assertion: window visibility or sample operation count");
        app.exit(1);
        return;
    }
    let case = if fixture.restored {
        "restored"
    } else {
        "locked"
    };
    println!(
        "PASS fixture={case} webview_visible=false linked_sdks=4 packaged_manifests=4 sample_requests=1 sample_effects={expected_effects}"
    );
    app.exit(0);
}

fn main() {
    let restored = match std::env::args().nth(1).as_deref() {
        Some("locked") => false,
        Some("restored") => true,
        _ => {
            eprintln!("Usage: spaceglance-firebase-tauri-probe locked|restored");
            std::process::exit(2);
        }
    };
    tauri::Builder::default()
        .manage(Mutex::new(Fixture {
            restored,
            session: SwiftSession::new(restored),
            requests: 0,
            sample_effects: 0,
        }))
        .setup(|app| {
            app.set_activation_policy(ActivationPolicy::Accessory);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            probe_status,
            probe_operation,
            probe_finish
        ])
        .run(tauri::generate_context!())
        .expect("Tauri WebView probe");
}
