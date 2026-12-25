import Foundation

public typealias AuthCallback = @convention(c) (UnsafePointer<CChar>?) -> Void

struct AuthStatus: Encodable {
    let signedIn: Bool
    var error: AuthFailure?
    var message: String?
    var latestVersion: String?
    var provider: Provider?
    var releaseAlerts: String?
}

final class AccessGate: @unchecked Sendable {
    static let shared = AccessGate()
    private let lock = NSLock()
    private var allowed = false

    func set(_ value: Bool) { lock.withLock { allowed = value } }
    func read() -> Bool { lock.withLock { allowed } }
}

@_cdecl("sg_auth_request")
public func sg_auth_request(_ action: UnsafePointer<CChar>?, _ callback: AuthCallback?) {
    guard let callback else { return }
    let command = action.flatMap { String(validatingCString: $0) }
    DispatchQueue.main.async {
        AuthCoordinator.shared.request(command) { status in
            let json = (try? JSONEncoder().encode(status)).flatMap { String(data: $0, encoding: .utf8) }
                ?? #"{"signedIn":false,"error":"failed"}"#
            // The callback must copy this string before returning.
            json.withCString { callback($0) }
        }
    }
}

@_cdecl("sg_auth_open_url")
public func sg_auth_open_url(_ rawURL: UnsafePointer<CChar>?) {
    guard let rawURL, let value = String(validatingCString: rawURL) else { return }
    DispatchQueue.main.async { AuthCoordinator.shared.openURL(value) }
}

@_cdecl("sg_auth_allowed")
public func sg_auth_allowed() -> Int32 { AccessGate.shared.read() ? 1 : 0 }
