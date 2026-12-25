import AppKit
import AuthenticationServices
import FirebaseAuth
import FirebaseCore
import GoogleSignIn
import Network

@MainActor
final class AuthCoordinator {
    static let shared = AuthCoordinator()
    typealias Reply = (AuthStatus) -> Void

    private struct Session: Equatable {
        let uid: String
        let provider: Provider
        let epoch = UUID()
    }

    private enum DeletionStage: Int {
        case started = 1, profileDeleted, providerRevoked
    }

    private final class Operation {
        let deleting: Bool
        var reply: Reply?
        var cancelled = false

        init(deleting: Bool, reply: @escaping Reply) {
            self.deleting = deleting
            self.reply = reply
        }
    }

    private let defaults = UserDefaults.standard
    private let providers = NativeProviders()
    private let cloud = AccountCloud()
    private let alerts = ReleaseAlerts()
    private let network = NWPathMonitor()
    private let rejectRestoreKey = "spaceglance.auth.signedOut"

    private var auth: Auth?
    private var listener: NSObjectProtocol?
    private var notifications: [NSObjectProtocol] = []
    private var clientID: String?
    private var callbackScheme: String?
    private var ready = false
    private var preparation: [(AuthFailure?) -> Void] = []
    private var online: Bool?
    private var session: Session?
    private var operation: Operation?
    private var intentEpoch = 0
    private var validating = false
    private var validatedSession: Session?
    private var validatedAt: Date?

    func request(_ action: String?, reply: @escaping Reply) {
        switch action {
        case "status": reply(snapshot())
        case "alertsOn", "alertsOff":
            guard session != nil, AccessGate.shared.read() else { reply(snapshot(.unavailable)); return }
            alerts.setEnabled(action == "alertsOn")
            reply(snapshot())
        case "signOut": signOut(reply)
        case "restore", "google", "apple", "delete":
            let intent = intentEpoch
            prepare { error in
                if let error { reply(self.snapshot(error)); return }
                if action != "restore", intent != self.intentEpoch {
                    reply(self.snapshot(.cancelled))
                    return
                }
                switch action {
                case "google": self.startSignIn(.google, reply: reply)
                case "apple": self.startSignIn(.apple, reply: reply)
                case "delete": self.startDelete(reply)
                default: reply(self.snapshot())
                }
            }
        default: reply(snapshot(.unavailable))
        }
    }

    func openURL(_ value: String) {
        guard let operation, !operation.cancelled else { return }
        providers.receiveURL(value)
    }

    private func prepare(_ completion: @escaping (AuthFailure?) -> Void) {
        if ready { completion(nil); return }
        if auth != nil { preparation.append(completion); return }
        guard let path = Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist"),
              let options = FirebaseOptions(contentsOfFile: path),
              options.projectID == "spaceglance", options.bundleID == "com.deviatech.spaceglance",
              Bundle.main.bundleIdentifier == options.bundleID
        else { completion(.unavailable); return }
        if let existing = FirebaseApp.app() {
            guard existing.options.googleAppID == options.googleAppID,
                  existing.options.projectID == options.projectID else { completion(.unavailable); return }
        } else {
            FirebaseApp.configure(options: options)
        }
        clientID = options.clientID ?? Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String
        callbackScheme = clientID?.split(separator: ".").reversed().joined(separator: ".")
        let instance = Auth.auth()
        auth = instance
        preparation.append(completion)
        listener = instance.addStateDidChangeListener { [weak self] _, _ in
            Task { @MainActor in self?.sdkStateChanged() }
        }
        alerts.start()
        observeUpdates()
    }

    private func sdkStateChanged() {
        if !ready {
            ready = true
            if let user = auth?.currentUser, deletionStage(uid: user.uid) != nil {
                lockSession()
            } else if defaults.bool(forKey: rejectRestoreKey), auth?.currentUser != nil {
                try? auth?.signOut()
            } else if let user = auth?.currentUser, let provider = provider(for: user),
                      deletionStage(uid: user.uid) == nil {
                grantSession(uid: user.uid, provider: provider)
            }
            let waiting = preparation
            preparation.removeAll()
            waiting.forEach { $0(nil) }
        } else if let session, auth?.currentUser?.uid != session.uid {
            invalidate()
        }
    }

    private func provider(for user: User) -> Provider? {
        let linked = user.providerData.map(\.providerID)
        if let hint = defaults.string(forKey: providerKey(user.uid)).flatMap(Provider.init(rawValue:)),
           linked.contains(hint.firebaseID) {
            return hint
        }
        let supported = [Provider.google, .apple].filter { linked.contains($0.firebaseID) }
        return supported.count == 1 ? supported.first : nil
    }

    private func providerKey(_ uid: String) -> String { "spaceglance.auth.provider." + uid }
    private func deletionKey(_ uid: String) -> String { "spaceglance.auth.deletion." + uid }
    private func deletionStage(uid: String) -> DeletionStage? {
        DeletionStage(rawValue: defaults.integer(forKey: deletionKey(uid)))
    }

    private func grantSession(uid: String, provider: Provider) {
        session = Session(uid: uid, provider: provider)
        AccessGate.shared.set(true)
        updateSession()
    }

    private func lockSession() {
        AccessGate.shared.set(false)
        session = nil
    }

    private func invalidate() {
        lockSession()
        defaults.set(true, forKey: rejectRestoreKey)
        try? auth?.signOut()
    }

    private func snapshot(_ failure: AuthFailure? = nil) -> AuthStatus {
        if let session, session.uid != auth?.currentUser?.uid { invalidate() }
        guard let session else {
            let pendingUser = auth?.currentUser.flatMap { deletionStage(uid: $0.uid) != nil ? $0 : nil }
            return AuthStatus(signedIn: false, error: failure ?? (pendingUser != nil ? .deletionPending : nil),
                              provider: pendingUser.flatMap(provider(for:)))
        }
        let info = cloud.publicConfig()
        return AuthStatus(signedIn: true, error: failure, message: info.message,
                          latestVersion: info.latestVersion, provider: session.provider, releaseAlerts: alerts.status)
    }

    private func startSignIn(_ provider: Provider, reply: @escaping Reply) {
        guard operation == nil, session == nil, let auth else { reply(snapshot(.unavailable)); return }
        if let user = auth.currentUser, deletionStage(uid: user.uid) != nil {
            reply(snapshot(.deletionPending))
            return
        }
        guard online != false else { reply(snapshot(.offline)); return }
        let work = Operation(deleting: false, reply: reply)
        operation = work
        // If the process quits mid-exchange, a late local SDK session must not restore.
        defaults.set(true, forKey: rejectRestoreKey)
        Task {
            var error: AuthFailure?
            do {
                let input = try await providers.authenticate(
                    provider, clientID: clientID, scheme: callbackScheme, requestAppleEmail: true
                )
                guard !work.cancelled else { throw AuthFailure.cancelled }
                let result = try await auth.signIn(with: input.credential)
                guard !work.cancelled else { throw AuthFailure.cancelled }
                guard auth.currentUser?.uid == result.user.uid else { throw AuthFailure.failed }
                guard deletionStage(uid: result.user.uid) == nil else { throw AuthFailure.deletionPending }
                defaults.set(provider.rawValue, forKey: providerKey(result.user.uid))
                defaults.removeObject(forKey: rejectRestoreKey)
                grantSession(uid: result.user.uid, provider: provider)
            } catch let cause {
                error = AuthFailure.classify(cause)
                if work.cancelled {
                    try? auth.signOut()
                    if provider == .google { GIDSignIn.sharedInstance.signOut() }
                }
            }
            finish(work, error)
        }
    }

    private func signOut(_ reply: Reply) {
        if operation?.deleting == true {
            reply(snapshot(.deletionPending))
            return
        }
        if let user = auth?.currentUser, deletionStage(uid: user.uid) != nil {
            reply(snapshot(.deletionPending))
            return
        }
        let lastProvider = session?.provider ?? auth?.currentUser.flatMap(provider(for:))
        intentEpoch &+= 1
        lockSession()
        defaults.set(true, forKey: rejectRestoreKey)
        if let operation {
            operation.cancelled = true
            let callback = operation.reply
            operation.reply = nil
            callback?(snapshot(.cancelled))
        }
        do {
            try auth?.signOut()
            if lastProvider == .google { GIDSignIn.sharedInstance.signOut() }
            reply(snapshot())
        } catch {
            reply(snapshot(.failed))
        }
    }

    private func startDelete(_ reply: @escaping Reply) {
        guard operation == nil, let auth, let user = auth.currentUser,
              let provider = session?.provider ?? provider(for: user)
        else { reply(snapshot(.unavailable)); return }
        let pending = deletionStage(uid: user.uid)
        guard session?.uid == user.uid || pending != nil else { reply(snapshot(.unavailable)); return }
        guard online != false else { reply(snapshot(pending == nil ? .offline : .deletionPending)); return }
        let work = Operation(deleting: true, reply: reply)
        operation = work
        lockSession()
        Task {
            do {
                try await delete(user: user, provider: provider, stage: pending, auth: auth)
                defaults.set(true, forKey: rejectRestoreKey)
                defaults.removeObject(forKey: deletionKey(user.uid))
                defaults.removeObject(forKey: providerKey(user.uid))
                cloud.forgetActivity(uid: user.uid)
                if auth.currentUser?.uid == user.uid { try? auth.signOut() }
                finish(work, nil)
            } catch {
                let unfinished = deletionStage(uid: user.uid) != nil
                if !unfinished, auth.currentUser?.uid == user.uid {
                    if AuthFailure.invalidates(error) { invalidate() }
                    else { grantSession(uid: user.uid, provider: provider) }
                }
                finish(work, unfinished ? .deletionPending : AuthFailure.classify(error))
            }
        }
    }

    private func delete(user: User, provider: Provider, stage: DeletionStage?, auth: Auth) async throws {
        if stage == .providerRevoked {
            do {
                try await deleteFirebaseUser(user)
                return
            } catch {
                let ns = error as NSError
                guard ns.domain == AuthErrors.domain,
                      AuthErrorCode(rawValue: ns.code) == .requiresRecentLogin else { throw error }
                // The upcoming reauthentication can renew the provider grant.
                defaults.set(DeletionStage.profileDeleted.rawValue, forKey: deletionKey(user.uid))
            }
        }
        let input = try await providers.authenticate(
            provider, clientID: clientID, scheme: callbackScheme, requestAppleEmail: false
        )
        let verified = try await user.reauthenticate(with: input.credential)
        guard verified.user.uid == user.uid, auth.currentUser?.uid == user.uid else { throw AuthFailure.conflict }
        let key = deletionKey(user.uid)
        if stage == nil || stage == .started {
            defaults.set(DeletionStage.started.rawValue, forKey: key)
            await cloud.waitForProfileWrite()
            guard auth.currentUser?.uid == user.uid, online != false else { throw AuthFailure.deletionPending }
            try await cloud.deleteProfile(uid: user.uid)
        }
        // Reauthentication may grant access again, even during a previously revoked retry.
        defaults.set(DeletionStage.profileDeleted.rawValue, forKey: key)
        guard auth.currentUser?.uid == user.uid else { throw AuthFailure.deletionPending }
        switch provider {
        case .google: try await GIDSignIn.sharedInstance.disconnect()
        case .apple:
            guard let code = input.appleCode, !code.isEmpty else { throw AuthFailure.deletionPending }
            try await auth.revokeToken(withAuthorizationCode: code)
        }
        defaults.set(DeletionStage.providerRevoked.rawValue, forKey: key)
        guard auth.currentUser?.uid == user.uid else { throw AuthFailure.deletionPending }
        try await deleteFirebaseUser(user)
    }

    private func deleteFirebaseUser(_ user: User) async throws {
        do { try await user.delete() }
        catch {
            let ns = error as NSError
            guard ns.domain == AuthErrors.domain, AuthErrorCode(rawValue: ns.code) == .userNotFound
            else { throw error }
        }
    }

    private func finish(_ work: Operation, _ error: AuthFailure?) {
        guard operation === work else { return }
        operation = nil
        let callback = work.reply
        work.reply = nil
        callback?(snapshot(error))
    }

    private func observeUpdates() {
        network.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            Task { @MainActor in
                self?.online = available
                if available { self?.alerts.refresh(); self?.updateSession() }
            }
        }
        network.start(queue: DispatchQueue(label: "spaceglance.auth.network"))
        let center = NotificationCenter.default
        notifications.append(center.addObserver(forName: NSApplication.didBecomeActiveNotification,
                                                object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.alerts.refresh(); self?.updateSession() }
        })
        notifications.append(center.addObserver(forName: ASAuthorizationAppleIDProvider.credentialRevokedNotification,
                                                object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.validateCurrentSession(force: true) }
        })
    }

    private func updateSession() {
        guard let session, session.uid == auth?.currentUser?.uid, online == true else { return }
        Task {
            await cloud.waitForProfileWrite()
            guard self.session == session else { return }
            cloud.reportActivity(uid: session.uid)
        }
        Task {
            guard self.session == session else { return }
            await cloud.fetch()
        }
        validateCurrentSession()
    }

    private func validateCurrentSession(force: Bool = false) {
        guard let session, let user = auth?.currentUser, session.uid == user.uid,
              !validating, online != false else { return }
        let now = Date()
        if !force, let validatedAt, validatedSession == session,
           now.timeIntervalSince(validatedAt) >= 0, now.timeIntervalSince(validatedAt) < 15 * 60 { return }
        validatedAt = now
        validatedSession = session
        validating = true
        Task {
            defer { validating = false }
            do {
                _ = try await user.getIDToken(forcingRefresh: true)
            } catch {
                if self.session == session, AuthFailure.invalidates(error) { invalidate() }
            }
            guard self.session == session, session.provider == .apple,
                  let identifier = user.providerData.first(where: { $0.providerID == Provider.apple.firebaseID })?.uid
            else { return }
            let state = try? await ASAuthorizationAppleIDProvider().credentialState(forUserID: identifier)
            if self.session == session, state == .revoked || state == .notFound { invalidate() }
        }
    }
}
