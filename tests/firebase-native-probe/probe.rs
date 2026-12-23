use std::ffi::c_void;
use std::ptr::NonNull;

unsafe extern "C" {
    fn probe_session_create() -> *mut c_void;
    fn probe_session_destroy(handle: *mut c_void);
    fn probe_session_state(handle: *mut c_void) -> i32;
    fn probe_session_restore_request(handle: *mut c_void) -> u64;
    fn probe_session_begin_sign_in(handle: *mut c_void) -> u64;
    fn probe_session_complete(handle: *mut c_void, request: u64, outcome: i32);
    fn probe_session_sign_out(handle: *mut c_void);
    fn probe_session_revoke(handle: *mut c_void);
    fn probe_session_report_cloud_quota(handle: *mut c_void) -> i32;
    #[cfg(firebase_sdk)]
    fn probe_sdk_linkage() -> u32;
}

#[cfg(firebase_sdk)]
#[test]
fn resolves_all_four_native_sdks() {
    let products = unsafe { probe_sdk_linkage() };
    for (bit, product) in [
        (1, "FirebaseAuth"),
        (2, "FirebaseFirestore"),
        (4, "FirebaseRemoteConfig"),
        (8, "GoogleSignIn"),
    ] {
        assert_ne!(products & bit, 0, "{product} API missing");
        println!("Linked API available: {product}");
    }
}

// Each test owns one Swift object and calls it synchronously from its own thread.
struct Probe(NonNull<c_void>);

#[derive(Debug, PartialEq, Eq)]
enum State {
    Restoring,
    SignedOut,
    SigningIn,
    SignedIn,
    Offline,
    Quota,
    Revoked,
}

#[repr(i32)]
enum Outcome {
    Authenticated = 0,
    NoSession = 1,
    Cancelled = 2,
    Offline = 3,
    Quota = 4,
}

impl Probe {
    fn new() -> Self {
        Self(NonNull::new(unsafe { probe_session_create() }).expect("Swift session handle"))
    }

    fn state(&self) -> State {
        match unsafe { probe_session_state(self.0.as_ptr()) } {
            0 => State::Restoring,
            1 => State::SignedOut,
            2 => State::SigningIn,
            3 => State::SignedIn,
            4 => State::Offline,
            5 => State::Quota,
            6 => State::Revoked,
            value => panic!("Unrecognized Swift session state {value}"),
        }
    }

    fn restore_request(&self) -> u64 {
        unsafe { probe_session_restore_request(self.0.as_ptr()) }
    }

    fn begin_sign_in(&self) -> u64 {
        unsafe { probe_session_begin_sign_in(self.0.as_ptr()) }
    }

    fn complete(&self, request: u64, outcome: Outcome) {
        unsafe { probe_session_complete(self.0.as_ptr(), request, outcome as i32) }
    }

    fn sign_out(&self) {
        unsafe { probe_session_sign_out(self.0.as_ptr()) }
    }

    fn revoke(&self) {
        unsafe { probe_session_revoke(self.0.as_ptr()) }
    }

    fn report_cloud_quota(&self) -> i32 {
        unsafe { probe_session_report_cloud_quota(self.0.as_ptr()) }
    }

    fn can_scan(&self) -> bool {
        self.state() == State::SignedIn
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        unsafe { probe_session_destroy(self.0.as_ptr()) }
    }
}

fn fresh_install() -> Probe {
    let probe = Probe::new();
    assert_eq!(probe.state(), State::Restoring);
    assert!(!probe.can_scan());
    let request = probe.restore_request();
    assert_ne!(request, 0);
    probe.complete(request, Outcome::NoSession);
    assert_eq!(probe.state(), State::SignedOut);
    probe
}

fn restored_session() -> Probe {
    let probe = Probe::new();
    let request = probe.restore_request();
    assert_ne!(request, 0);
    probe.complete(request, Outcome::Authenticated);
    assert!(probe.can_scan());
    probe
}

#[test]
fn first_launch_offline_stays_locked() {
    let probe = fresh_install();
    let request = probe.begin_sign_in();
    assert_ne!(request, 0);
    probe.complete(request, Outcome::Offline);
    assert_eq!(probe.state(), State::Offline);
    assert!(!probe.can_scan());
}

#[test]
fn cancelled_sign_in_stays_locked_and_can_retry() {
    let probe = fresh_install();
    let first = probe.begin_sign_in();
    assert_ne!(first, 0);
    assert_eq!(probe.state(), State::SigningIn);
    assert_eq!(probe.begin_sign_in(), 0);
    probe.complete(first, Outcome::Cancelled);
    assert_eq!(probe.state(), State::SignedOut);
    assert!(!probe.can_scan());
    let retry = probe.begin_sign_in();
    assert_ne!(retry, 0);
    assert_ne!(retry, first);
    probe.complete(first, Outcome::Authenticated);
    assert!(!probe.can_scan());
    probe.complete(retry, Outcome::Authenticated);
    assert!(probe.can_scan());
}

#[test]
fn locally_restored_session_allows_scan_without_network() {
    restored_session();
}

#[test]
fn sign_out_closes_access() {
    let probe = restored_session();
    probe.sign_out();
    assert_eq!(probe.state(), State::SignedOut);
    assert!(!probe.can_scan());
}

#[test]
fn late_sign_in_after_sign_out_cannot_reopen_access() {
    let probe = fresh_install();
    let stale = probe.begin_sign_in();
    assert_ne!(stale, 0);
    probe.sign_out();
    probe.complete(stale, Outcome::Authenticated);
    assert_eq!(probe.state(), State::SignedOut);
    assert!(!probe.can_scan());
}

#[test]
fn confirmed_revocation_invalidates_pending_restore() {
    let probe = Probe::new();
    let stale = probe.restore_request();
    assert_ne!(stale, 0);
    probe.revoke();
    probe.complete(stale, Outcome::Authenticated);
    assert_eq!(probe.state(), State::Revoked);
    assert!(!probe.can_scan());
}

#[test]
fn auth_quota_stays_locked_but_cloud_quota_preserves_access() {
    let probe = fresh_install();
    let request = probe.begin_sign_in();
    assert_ne!(request, 0);
    probe.complete(request, Outcome::Quota);
    assert_eq!(probe.state(), State::Quota);
    assert!(!probe.can_scan());

    let restored = restored_session();
    assert_eq!(restored.report_cloud_quota(), Outcome::Quota as i32);
    assert!(restored.can_scan());
}
