import AppKit
import FirebaseMessaging
import UserNotifications

// Preference and subscription belong to this installation, independent of the Firebase UID.
@MainActor
final class ReleaseAlerts: NSObject, MessagingDelegate, UNUserNotificationCenterDelegate {
    private let defaults = UserDefaults.standard
    private let enabledKey = "spaceglance.releases.enabled"
    private let topicKey = "spaceglance.releases.topic"
    private let available = Bundle.main.object(forInfoDictionaryKey: "SpaceGlanceReleaseAlerts") as? Bool == true
    private var registration: Task<Void, Never>?
    private var subscriptionID: UUID?
    private(set) var status: String?

    private var enabled: Bool { defaults.bool(forKey: enabledKey) }
    private var center: UNUserNotificationCenter { .current() }

    func start() {
        guard available else { return }
        center.delegate = self
        Messaging.messaging().delegate = self
        status = "off"
        refresh()
    }

    func refresh() {
        guard available, enabled, registration == nil else { return }
        register(prompt: false)
    }

    func setEnabled(_ value: Bool) {
        guard available else { return }
        if value {
            guard registration == nil else { return }
            register(prompt: true)
        } else {
            stop()
        }
    }

    private func stop() {
        registration?.cancel()
        registration = nil
        subscriptionID = nil
        defaults.set(false, forKey: enabledKey)
        status = "off"
        if let topic = defaults.string(forKey: topicKey) {
            Messaging.messaging().unsubscribe(fromTopic: topic)
        }
        NSApp.unregisterForRemoteNotifications()
    }

    private func register(prompt: Bool) {
        if status != "on" { status = "pending" }
        registration = Task {
            defer { if !Task.isCancelled { registration = nil } }
            do {
                let settings = await center.notificationSettings()
                try Task.checkCancellation()
                var allowed = settings.authorizationStatus == .authorized
                if prompt && settings.authorizationStatus == .notDetermined {
                    allowed = try await center.requestAuthorization(options: [.alert])
                }
                try Task.checkCancellation()
                guard allowed else {
                    stop()
                    status = "denied"
                    return
                }
                defaults.set(true, forKey: enabledKey)
                let messaging = Messaging.messaging()
                // The Firebase delegate proxy forwards the APNs callback from Tauri's app delegate.
                NSApp.registerForRemoteNotifications()
                for _ in 0..<60 {
                    if messaging.apnsToken != nil { break }
                    try await Task.sleep(nanoseconds: 250_000_000)
                }
                guard messaging.apnsToken != nil else { status = "retry"; return }
                try Task.checkCancellation()
                // subscribe(toTopic:) fetches the current registration from FCM.
                if subscriptionID == nil { subscribe() }
            } catch {
                if !Task.isCancelled { status = enabled ? "retry" : "failed" }
            }
        }
    }

    nonisolated func messaging(_ messaging: Messaging, didReceiveRegistrationToken token: String?) {
        Task { @MainActor in
            guard enabled, let token, !token.isEmpty, registration == nil,
                  Messaging.messaging().apnsToken != nil else { return }
            subscribe()
        }
    }

    private func subscribe() {
        guard let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              Version(version) != nil else { status = "retry"; return }
        let topic = "spaceglance-mac-" + version
        let messaging = Messaging.messaging()
        if let previous = defaults.string(forKey: topicKey), previous != topic {
            messaging.unsubscribe(fromTopic: previous)
        }
        defaults.set(topic, forKey: topicKey)
        let id = UUID()
        subscriptionID = id
        status = "pending"
        messaging.subscribe(toTopic: topic) { [weak self] error in
            Task { @MainActor in
                guard let self, self.enabled, self.subscriptionID == id else { return }
                if error != nil { self.subscriptionID = nil }
                self.status = error == nil ? "on" : "retry"
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        let version = notification.request.content.userInfo["releaseVersion"] as? String
        Task { @MainActor in
            let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
            guard enabled, let installed = current.flatMap(Version.init),
                  let release = version.flatMap(Version.init), installed < release else {
                completion([])
                return
            }
            completion([.banner, .list])
        }
    }
}
