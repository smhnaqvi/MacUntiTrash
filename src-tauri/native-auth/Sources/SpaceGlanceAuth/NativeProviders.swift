import AppKit
import AuthenticationServices
import CryptoKit
import FirebaseAuth
import GoogleSignIn
import Security

enum Provider: String, Codable {
    case google, apple

    var firebaseID: String { rawValue + ".com" }
}

enum AuthFailure: String, Codable, Error {
    case offline, cancelled, unavailable, conflict, failed, deletionPending

    static func classify(_ error: Error) -> AuthFailure {
        if let result = error as? AuthFailure { return result }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain {
            switch ns.code {
            case NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost,
                 NSURLErrorTimedOut, NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost:
                return .offline
            case NSURLErrorCancelled: return .cancelled
            default: break
            }
        }
        if ns.domain == AuthErrors.domain {
            switch AuthErrorCode(rawValue: ns.code) {
            case .networkError: return .offline
            case .accountExistsWithDifferentCredential, .credentialAlreadyInUse, .userMismatch:
                return .conflict
            case .operationNotAllowed, .appNotAuthorized, .keychainError: return .unavailable
            default: break
            }
        }
        if ns.domain == "com.google.GIDSignIn" {
            if ns.code == -5 { return .cancelled }
            if ns.code == -2 { return .unavailable }
        }
        if (error as? ASAuthorizationError)?.code == .canceled {
            return .cancelled
        }
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? NSError, underlying !== ns {
            if underlying.domain == NSURLErrorDomain, underlying.code == NSURLErrorNotConnectedToInternet {
                return .offline
            }
        }
        return .failed
    }

    static func invalidates(_ error: Error) -> Bool {
        let ns = error as NSError
        guard ns.domain == AuthErrors.domain else { return false }
        switch AuthErrorCode(rawValue: ns.code) {
        case .userDisabled, .userNotFound, .invalidUserToken, .userTokenExpired: return true
        default: return false
        }
    }
}

struct ProviderCredential {
    let credential: AuthCredential
    var appleCode: String?
}

@MainActor
final class NativeProviders: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var googleInFlight = false
    private var googleScheme: String?
    private var appleRequest: AppleRequest?

    private struct AppleRequest {
        let controller: ASAuthorizationController
        let window: NSWindow
        let nonce: String
        let result: CheckedContinuation<ProviderCredential, Error>
    }

    private func presentationWindow() throws -> NSWindow {
        guard let app = NSApp, let window = app.keyWindow ?? app.mainWindow, window.isVisible else {
            throw AuthFailure.unavailable
        }
        return window
    }

    func authenticate(_ provider: Provider, clientID: String?, scheme: String?, requestAppleEmail: Bool) async throws -> ProviderCredential {
        let window = try presentationWindow()
        switch provider {
        case .apple:
            return try await signInWithApple(window, requestEmail: requestAppleEmail)
        case .google:
            guard let clientID, let scheme,
                  clientID.split(separator: ".").reversed().joined(separator: ".") == scheme,
                  Self.registeredSchemes.contains(scheme)
            else { throw AuthFailure.unavailable }
            let signIn = GIDSignIn.sharedInstance
            signIn.configuration = GIDConfiguration(clientID: clientID)
            googleScheme = scheme
            googleInFlight = true
            defer {
                googleInFlight = false
                googleScheme = nil
            }
            let result = try await signIn.signIn(withPresenting: window)
            guard let token = result.user.idToken?.tokenString, !token.isEmpty else { throw AuthFailure.failed }
            return ProviderCredential(credential: GoogleAuthProvider.credential(
                withIDToken: token, accessToken: result.user.accessToken.tokenString
            ))
        }
    }

    private static var registeredSchemes: [String] {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? [])
            .flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
    }

    func receiveURL(_ raw: String) {
        guard googleInFlight, let url = URL(string: raw),
              url.scheme == googleScheme, url.path == "/oauth2callback" else { return }
        GIDSignIn.sharedInstance.handle(url)
    }

    private func signInWithApple(_ window: NSWindow, requestEmail: Bool) async throws -> ProviderCredential {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw AuthFailure.failed
        }
        let nonce = bytes.map { String(format: "%02x", $0) }.joined()
        let request = ASAuthorizationAppleIDProvider().createRequest()
        if requestEmail { request.requestedScopes = [.email] }
        request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self
        return try await withCheckedThrowingContinuation { continuation in
            appleRequest = AppleRequest(controller: controller, window: window, nonce: nonce, result: continuation)
            controller.performRequests()
        }
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        appleRequest?.window ?? ASPresentationAnchor()
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let request = takeAppleRequest(controller) else { return }
        guard let apple = authorization.credential as? ASAuthorizationAppleIDCredential,
              let token = apple.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
              !token.isEmpty
        else {
            request.result.resume(throwing: AuthFailure.failed)
            return
        }
        request.result.resume(returning: ProviderCredential(
            credential: OAuthProvider.appleCredential(withIDToken: token, rawNonce: request.nonce, fullName: nil),
            appleCode: apple.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }
        ))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        takeAppleRequest(controller)?.result.resume(throwing: error)
    }

    private func takeAppleRequest(_ controller: ASAuthorizationController) -> AppleRequest? {
        guard let request = appleRequest, request.controller === controller else { return nil }
        appleRequest = nil
        return request
    }
}
