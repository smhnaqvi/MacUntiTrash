// Test fixture only. Events model SDK outcomes without Firebase or Keychain.
private enum State: Int32 {
    case restoring = 0, signedOut, signingIn, signedIn, offline, quota, revoked
}

private enum Outcome: Int32 {
    case authenticated = 0, noSession, cancelled, offline, quota
}

private final class Session {
    var state: State = .restoring
    var generation: UInt64 = 1

    func beginSignIn() -> UInt64 {
        switch state {
        case .signedOut, .offline, .quota, .revoked:
            generation += 1
            state = .signingIn
            return generation
        case .restoring, .signingIn, .signedIn:
            return 0
        }
    }

    func complete(_ request: UInt64, _ outcome: Outcome) {
        guard request == generation, state == .restoring || state == .signingIn else { return }
        switch outcome {
        case .authenticated: state = .signedIn
        case .noSession, .cancelled: state = .signedOut
        case .offline: state = .offline
        case .quota: state = .quota
        }
    }

    func close(_ result: State) {
        generation += 1
        state = result
    }
}

private func session(_ handle: UnsafeMutableRawPointer) -> Session {
    Unmanaged<Session>.fromOpaque(handle).takeUnretainedValue()
}

@_cdecl("probe_session_create")
public func createSession() -> UnsafeMutableRawPointer {
    Unmanaged.passRetained(Session()).toOpaque()
}

@_cdecl("probe_session_destroy")
public func destroySession(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<Session>.fromOpaque(handle).release()
}

@_cdecl("probe_session_state")
public func readState(_ handle: UnsafeMutableRawPointer) -> Int32 {
    session(handle).state.rawValue
}

@_cdecl("probe_session_restore_request")
public func restoreRequest(_ handle: UnsafeMutableRawPointer) -> UInt64 {
    let current = session(handle)
    return current.state == .restoring ? current.generation : 0
}

@_cdecl("probe_session_begin_sign_in")
public func beginSignIn(_ handle: UnsafeMutableRawPointer) -> UInt64 {
    session(handle).beginSignIn()
}

@_cdecl("probe_session_complete")
public func complete(_ handle: UnsafeMutableRawPointer, _ request: UInt64, _ rawOutcome: Int32) {
    guard let outcome = Outcome(rawValue: rawOutcome) else { return }
    session(handle).complete(request, outcome)
}

@_cdecl("probe_session_sign_out")
public func signOut(_ handle: UnsafeMutableRawPointer) {
    session(handle).close(.signedOut)
}

@_cdecl("probe_session_revoke")
public func revoke(_ handle: UnsafeMutableRawPointer) {
    session(handle).close(.revoked)
}

@_cdecl("probe_session_report_cloud_quota")
public func reportCloudQuota(_ handle: UnsafeMutableRawPointer) -> Int32 {
    // A cloud feature's quota error does not change session state.
    session(handle).state == .signedIn ? Outcome.quota.rawValue : Outcome.noSession.rawValue
}
