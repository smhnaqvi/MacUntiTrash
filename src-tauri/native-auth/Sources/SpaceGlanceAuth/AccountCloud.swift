import FirebaseFirestore
import FirebaseRemoteConfig
import Foundation

struct PublicConfig {
    var message: String?
    var latestVersion: String?
}

@MainActor
final class AccountCloud {
    private let defaults = UserDefaults.standard
    private var config: RemoteConfig?
    private var profileWrite: Task<Void, Never>?
    private var profileAttempts: [String: Date] = [:]
    private var fetchAttempt: Date?
    private let minimumFetchInterval: TimeInterval = 12 * 60 * 60

    private var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    func reportActivity(uid: String) {
        let version = appVersion
        guard profileWrite == nil, !version.isEmpty, version.count <= 32 else { return }
        let now = Date()
        if let last = profileAttempts[uid], now.timeIntervalSince(last) >= 0,
           now.timeIntervalSince(last) < 15 * 60 { return }
        let key = "spaceglance.auth.activity." + uid
        if let previous = defaults.dictionary(forKey: key), previous["version"] as? String == version,
           let date = previous["date"] as? Date, now.timeIntervalSince(date) >= 0,
           now.timeIntervalSince(date) < 24 * 60 * 60 { return }

        profileAttempts[uid] = now
        profileWrite = Task {
            defer { profileWrite = nil }
            do {
                let db = Firestore.firestore()
                let profile = db.collection("profiles").document(uid)
                // Online transaction, so a cached write cannot recreate the profile after deletion.
                _ = try await db.runTransaction { transaction, _ in
                    transaction.setData(["appVersion": version, "lastActiveAt": FieldValue.serverTimestamp()],
                                        forDocument: profile, merge: true)
                    return nil
                }
                defaults.set(["version": version, "date": Date()], forKey: key)
            } catch {
                // Cloud quota and connectivity do not govern local access.
            }
        }
    }

    func waitForProfileWrite() async { await profileWrite?.value }

    func deleteProfile(uid: String) async throws {
        let db = Firestore.firestore()
        let profile = db.collection("profiles").document(uid)
        _ = try await db.runTransaction { transaction, _ in
            transaction.deleteDocument(profile)
            return nil
        }
    }

    func forgetActivity(uid: String) {
        defaults.removeObject(forKey: "spaceglance.auth.activity." + uid)
        profileAttempts.removeValue(forKey: uid)
    }

    func publicConfig() -> PublicConfig {
        let remote = config ?? initializeRemoteConfig()
        let announcement = remote["announcement_enabled"].boolValue
            ? Self.plainMessage(remote["announcement_text"].stringValue) : nil
        let promotion = remote["promotion_enabled"].boolValue
            ? Self.plainMessage(remote["promotion_text"].stringValue) : nil
        let version = remote["latest_version"].stringValue
        let next = Version(version).flatMap { newer in Version(appVersion).map { $0 < newer } } == true
            ? version : nil
        return PublicConfig(message: announcement ?? promotion, latestVersion: next)
    }

    func fetch() async {
        let now = Date()
        if let fetchAttempt, now.timeIntervalSince(fetchAttempt) >= 0,
           now.timeIntervalSince(fetchAttempt) < minimumFetchInterval { return }
        fetchAttempt = now
        let remote = config ?? initializeRemoteConfig()
        _ = try? await remote.fetchAndActivate()
    }

    private func initializeRemoteConfig() -> RemoteConfig {
        let remote = RemoteConfig.remoteConfig()
        let settings = RemoteConfigSettings()
        settings.minimumFetchInterval = minimumFetchInterval
        settings.fetchTimeout = 15
        remote.configSettings = settings
        remote.setDefaults([
            "latest_version": appVersion as NSString,
            "announcement_enabled": NSNumber(value: false),
            "announcement_text": "" as NSString,
            "promotion_enabled": NSNumber(value: false),
            "promotion_text": "" as NSString,
        ])
        config = remote
        return remote
    }

    static func plainMessage(_ value: String) -> String? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 240, !text.contains("<"), !text.contains(">"),
              !text.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) && $0 != "\n" })
        else { return nil }
        let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        guard links?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil else { return nil }
        return text
    }
}

struct Version: Comparable {
    private let core: [String]
    private let prerelease: [String]

    init?(_ value: String) {
        guard value.utf8.count <= 128 else { return nil }
        let build = value.split(separator: "+", omittingEmptySubsequences: false)
        guard build.count <= 2, build.count == 1 || Self.identifiers(build[1]) != nil else { return nil }
        let version = build[0].split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        let core = version[0].split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard core.count == 3, core.allSatisfy({ Self.numeric($0) && ($0.count == 1 || $0.first != "0") }) else {
            return nil
        }
        let pre = version.count == 2 ? Self.identifiers(version[1]) : []
        guard let pre, pre.allSatisfy({ !Self.numeric($0) || $0.count == 1 || $0.first != "0" }) else { return nil }
        self.core = core
        prerelease = pre
    }

    static func < (lhs: Version, rhs: Version) -> Bool {
        for (left, right) in zip(lhs.core, rhs.core) where left != right {
            return numericLess(left, right)
        }
        if lhs.prerelease.isEmpty || rhs.prerelease.isEmpty {
            return !lhs.prerelease.isEmpty && rhs.prerelease.isEmpty
        }
        for (left, right) in zip(lhs.prerelease, rhs.prerelease) where left != right {
            let leftNumeric = numeric(left), rightNumeric = numeric(right)
            if leftNumeric && rightNumeric { return numericLess(left, right) }
            if leftNumeric != rightNumeric { return leftNumeric }
            return left < right
        }
        return lhs.prerelease.count < rhs.prerelease.count
    }

    private static func numericLess(_ left: String, _ right: String) -> Bool {
        left.count == right.count ? left < right : left.count < right.count
    }

    private static func numeric(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.allSatisfy { (48...57).contains($0) }
    }

    private static func identifiers(_ value: Substring) -> [String]? {
        let items = value.split(separator: ".", omittingEmptySubsequences: false)
        guard items.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
        } }) else { return nil }
        return items.map(String.init)
    }
}
