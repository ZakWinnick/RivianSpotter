import SwiftUI
#if canImport(UIKit)
import UIKit
#endif
import AuthenticationServices
import CryptoKit
import Security
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// The optional RivSpotter account: Sign in with Apple, sessions, and private journal sync with the
/// RivSpotter service. Signed out, nothing here runs and the journal stays in private iCloud only.
/// Where public pages live. v2 runs on the beta site until it launches.
enum PublicPage {
    static let host = "https://beta.rivspotter.com"
}

struct AccountProfile: Codable, Equatable {
    struct Deletion: Codable, Equatable { let requestedAt: Double; let permanentAt: Double }
    let id: String
    let alias: String
    var displayName: String?
    var isPublic: Bool
    var deletion: Deletion?
    /// The awards shown on the public profile, as this person's devices last sent them.
    var awards: [PublishedAward]?
    /// Roles the service grants, such as moderator.
    var roles: [String]?
    /// The confirmed email address, if the person added one, and which emails they get.
    var email: String?
    var emailPrefs: EmailPrefs?
    /// The profile picture, a signed link valid for an hour; nil shows the initial.
    var avatarUrl: String?
    /// The public page's address (rivspotter.com/u/<handle>), once the page is on.
    var handle: String?
    /// Which sections the public page shows. Each is off until turned on; Wait a Day is on.
    var page: PageSettings?
    struct PageSettings: Codable, Equatable {
        var checkIns = false, awards = false, posts = false, baseCamp = false, waitADay = false
    }
    var pageSettings: PageSettings { page ?? PageSettings() }
    var pageURL: URL? { handle.flatMap { URL(string: "\(PublicPage.host)/u/\($0)") } }
    struct EmailPrefs: Codable, Equatable {
        var posts: Bool
        var account: Bool
    }
    var shownName: String { displayName ?? alias }
    var isModerator: Bool { (roles ?? []).contains { $0 == "moderator" || $0 == "admin" } }
}

/// An award as the service keeps it: its ID and when it was earned, in milliseconds.
struct PublishedAward: Codable, Equatable {
    let id: String
    let earnedAt: Double
}

enum AccountError: LocalizedError {
    case unavailable, signedOut, offline
    case server(status: Int, code: String, message: String?)
    var errorDescription: String? {
        switch self {
        case .unavailable: "RivSpotter accounts aren’t available in this version."
        case .signedOut: "You were signed out. Sign in again to keep syncing."
        case .offline: "Couldn’t reach RivSpotter for a while. Your journal is saved on this device and will sync when you’re back online."
        case .server(_, "clock_ahead", _): "This device’s clock is ahead. Check Date & Time in Settings, then sync again."
        case .server(_, _, let message?): message
        case .server(let status, let code, nil): "RivSpotter couldn’t complete that (\(status) \(code)). Try again later."
        }
    }
    var code: String? { if case .server(_, let code, _) = self { code } else { nil } }
}

/// The RivSpotter service, at the address in the app's Info.plist (`RSCommunityAPI`).
struct CommunityAPI {
    let base: URL
    /// Waits for a connection (coming back to the app, a tunnel, Wi-Fi handoff) instead of failing
    /// at once, but gives up after a minute and a half so a sync never hangs.
    private static let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = true
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 90
        return URLSession(configuration: config)
    }()
    static var configured: CommunityAPI? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "RSCommunityAPI") as? String,
              let url = URL(string: value), url.scheme == "https" else { return nil }
        return CommunityAPI(base: url)
    }

    func send<Response: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [],
                                   body: (any Encodable)? = nil, token: String? = nil) async throws -> Response {
        let data = try await raw(method, path, query: query, body: body, token: token)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    @discardableResult
    func raw(_ method: String, _ path: String, query: [URLQueryItem] = [], body: (any Encodable)? = nil,
             token: String? = nil) async throws -> Data {
        var components = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!, timeoutInterval: 30)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await Self.session.data(for: request) }
        catch { throw AccountError.offline }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            struct Problem: Decodable { let error: String; let message: String? }
            let problem = try? JSONDecoder().decode(Problem.self, from: data)
            throw AccountError.server(status: status, code: problem?.error ?? "error", message: problem?.message)
        }
        return data
    }

    /// Uploads a photo to the short-lived address the service signed for it.
    static func upload(_ data: Data, to url: URL, headers: [String: String]) async throws {
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = "PUT"
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let response: URLResponse
        do { (_, response) = try await session.upload(for: request, from: data) }
        catch { throw AccountError.offline }
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw AccountError.server(status: (response as? HTTPURLResponse)?.statusCode ?? 0, code: "upload_failed",
                                      message: "The photo couldn’t upload. Try again.")
        }
    }
}

/// The refresh token, kept in the Keychain on this device only.
enum AccountKeychain {
    private static let service = "com.rivianspotter.account"
    private static func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "refresh"]
    }
    static func read() -> String? {
        var item: CFTypeRef?
        var search = query(); search[kSecReturnData as String] = true
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func write(_ token: String?) {
        SecItemDelete(query() as CFDictionary)
        guard let token else { return }
        var item = query()
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }
}

@MainActor
final class AccountSession: ObservableObject {
    @Published private(set) var profile: AccountProfile?
    @Published private(set) var syncOn = false
    @Published private(set) var syncing = false
    @Published private(set) var lastSync: Date?
    @Published private(set) var problem: String?
    /// The last sync couldn't reach the service; it's retrying on its own.
    @Published private(set) var waitingForNetwork = false
    private var offlineRetries = 0
    /// Set after a sign-in on this device until the person decides whether to sync their journal.
    @Published var askToSync = false
    /// After a deletion request: when the account will be gone for good.
    @Published var deletionNotice: Date?

    private let api = CommunityAPI.configured
    var available: Bool { api != nil }
    private var accessToken: String?
    private var accessExpiry = Date.distantPast
    private var nonce = ""
    private var storage: CloudJournalStorage?
    private var ledgerURL: URL?
    private var onMerged: () -> Void = {}
    private var pendingSync: Task<Void, Never>?
    private let defaults = UserDefaults.standard

    init() {
        #if DEBUG
        // Screenshots: `-ScreenshotSignedIn YES` shows a signed-in moderator without a real session.
        if UserDefaults.standard.bool(forKey: "ScreenshotSignedIn") {
            profile = AccountProfile(id: "me", alias: "Ridge Otter", displayName: "Zak", isPublic: false, roles: ["moderator"],
                                     email: UserDefaults.standard.bool(forKey: "ScreenshotEmail") ? "zak@example.com" : nil,
                                     emailPrefs: .init(posts: true, account: false))
            return
        }
        #endif
        if let data = defaults.data(forKey: "account.profile"), let saved = try? JSONDecoder().decode(AccountProfile.self, from: data),
           AccountKeychain.read() != nil {
            profile = saved
            syncOn = defaults.bool(forKey: "account.sync.\(saved.id)")
        }
    }

    /// Called once the journal is open. `onMerged` reloads the app's view of the journal.
    func attach(storage: CloudJournalStorage, directory: URL, onMerged: @escaping () -> Void) {
        self.storage = storage
        ledgerURL = directory.appendingPathComponent("account-sync.json")
        self.onMerged = onMerged
        if let profile, let ledgerURL { lastSync = SyncLedger.load(from: ledgerURL, accountID: profile.id).lastSync }
        scheduleSync(after: 1)
    }

    // MARK: Sign in with Apple

    func prepare(_ request: ASAuthorizationAppleIDRequest) {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        // Apple puts this value in the identity token, and the service checks that it matches.
        nonce = SHA256.hash(data: Data(bytes)).map { String(format: "%02x", $0) }.joined()
        request.nonce = nonce
        request.requestedScopes = []
    }

    func complete(_ result: Result<ASAuthorization, Error>) async {
        problem = nil
        guard case .success(let authorization) = result else {
            if case .failure(let error) = result, (error as? ASAuthorizationError)?.code != .canceled {
                problem = "Sign in with Apple didn’t finish. \(error.localizedDescription)"
            }
            return
        }
        guard let api, let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let identity = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }) else {
            problem = AccountError.unavailable.localizedDescription; return
        }
        struct Request: Encodable { let identityToken: String; let authorizationCode: String?; let nonce: String; let platform = "ios" }
        struct Response: Decodable { let accessToken: String; let refreshToken: String; let expiresIn: Double; let user: AccountProfile; let created: Bool }
        do {
            let response: Response = try await api.send("POST", "v1/session", body: Request(
                identityToken: identity, authorizationCode: credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) },
                nonce: nonce))
            store(access: response.accessToken, refresh: response.refreshToken, expiresIn: response.expiresIn)
            setProfile(response.user)
            if defaults.object(forKey: "account.sync.\(response.user.id)") == nil { askToSync = true }
            else { syncOn = defaults.bool(forKey: "account.sync.\(response.user.id)"); scheduleSync(after: 0) }
        } catch { problem = error.localizedDescription }
    }

    func setSync(_ on: Bool) {
        guard let profile else { return }
        defaults.set(on, forKey: "account.sync.\(profile.id)")
        syncOn = on
        askToSync = false
        if on { scheduleSync(after: 0) }
    }

    func signOut() async {
        if let token = try? await validToken() { _ = try? await api?.raw("DELETE", "v1/session", token: token) }
        endSession(keepProblem: false)
    }

    /// Apple requires deletion in the app. The service hides the account at once and deletes it
    /// for good after 30 days; signing in again before then restores it.
    func deleteAccount() async -> Bool {
        do {
            let token = try await validToken()
            let profile: AccountProfile = try await api!.send("DELETE", "v1/me", token: token)
            deletionNotice = profile.deletion.map { Date(timeIntervalSince1970: $0.permanentAt / 1000) }
            endSession(keepProblem: false)
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    /// The service, for reads anyone can make (a place's posts).
    var communityAPI: CommunityAPI? { api }

    /// A signed-in call, for features built on the account (posts, reports, moderation).
    func signed<Response: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws -> Response {
        guard let api else { throw AccountError.unavailable }
        return try await api.send(method, path, body: body, token: try await validToken())
    }
    /// A signed-in call whose answer has no body (a deletion).
    func signedNoContent(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws {
        guard let api else { throw AccountError.unavailable }
        try await api.raw(method, path, body: body, token: try await validToken())
    }

    /// The awards this device has earned, supplied by the app's store.
    var earnedAwards: () -> [EarnedAward] = { [] }

    @Published private(set) var avatarBusy = false

    /// Sets the profile picture: redrawn on this device first (`PhotoPreparation.avatarJPEG`),
    /// uploaded like a photo, then set on the account, which syncs it with the website.
    func setAvatar(_ jpeg: Data) async -> Bool {
        struct Ask: Encodable { let contentType = "image/jpeg"; let bytes: Int }
        struct Slot: Decodable { let photoKey: String; let uploadUrl: String; let uploadHeaders: [String: String]? }
        struct Body: Encodable { let photoKey: String }
        guard !avatarBusy, let owner = profile?.id else { return false }
        avatarBusy = true
        defer { avatarBusy = false }
        do {
            let slot: Slot = try await signed("POST", "v1/photos/upload", body: Ask(bytes: jpeg.count))
            guard let url = URL(string: slot.uploadUrl) else { throw AccountError.unavailable }
            try await CommunityAPI.upload(jpeg, to: url, headers: slot.uploadHeaders ?? ["Content-Type": "image/jpeg"])
            let next: AccountProfile = try await signed("PUT", "v1/me/avatar", body: Body(photoKey: slot.photoKey))
            // Signed out (or switched accounts) while this was in flight: don't bring the old account back.
            guard profile?.id == owner, next.id == owner else { return false }
            setProfile(next); problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    func removeAvatar() async -> Bool {
        guard !avatarBusy, let owner = profile?.id else { return false }
        avatarBusy = true
        defer { avatarBusy = false }
        do {
            let next: AccountProfile = try await signed("DELETE", "v1/me/avatar")
            guard profile?.id == owner, next.id == owner else { return false }
            setProfile(next); problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    /// Turns one section of the public page on or off (keys: checkIns, awards, posts, baseCamp, waitADay).
    func setPage(_ key: String, _ on: Bool) async -> Bool {
        struct Change: Encodable { let page: [String: Bool] }
        guard let owner = profile?.id else { return false }
        do {
            let next: AccountProfile = try await signed("PATCH", "v1/me", body: Change(page: [key: on]))
            guard profile?.id == owner, next.id == owner else { return false }
            setProfile(next); problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    /// Turns the public page on or off. It shows the name and picture, plus only the sections turned on.
    func setPublic(_ on: Bool) async -> Bool {
        struct Change: Encodable { let isPublic: Bool }
        do {
            let token = try await validToken()
            let profile: AccountProfile = try await api!.send("PATCH", "v1/me", body: Change(isPublic: on), token: token)
            setProfile(profile); problem = nil
            if on { await publishAwards() }
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    private var pendingPublish: Task<Void, Never>?
    private func schedulePublish(after seconds: Double) {
        guard profile?.isPublic == true else { return }
        pendingPublish?.cancel()
        pendingPublish = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await self?.publishAwards()
        }
    }

    /// Sends the earned awards to the account when the profile is public and they've changed.
    func publishAwards() async {
        guard let profile, profile.isPublic else { return }
        struct Change: Encodable { let awards: [PublishedAward] }
        let earned = earnedAwards().map { PublishedAward(id: $0.id, earnedAt: ($0.earnedAt.timeIntervalSince1970 * 1000).rounded(.down)) }
        guard earned != (profile.awards ?? []) else { return }
        do {
            let token = try await validToken()
            let next: AccountProfile = try await api!.send("PATCH", "v1/me", body: Change(awards: earned), token: token)
            if self.profile?.id == next.id { setProfile(next) }
        } catch {
            // Tried again after the next sync; the public profile keeps its last list meanwhile.
        }
    }

    // MARK: Email

    /// An address waiting for its confirmation link to be opened.
    @Published private(set) var pendingEmail: String?

    /// Sends a confirmation link. The address joins the account only once the link is opened.
    func requestEmail(_ address: String) async -> Bool {
        struct Request: Encodable { let email: String }
        struct Response: Decodable { let pending: String }
        do {
            let response: Response = try await signed("POST", "v1/me/email", body: Request(email: address.trimmingCharacters(in: .whitespacesAndNewlines)))
            pendingEmail = response.pending; problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    func removeEmail() async -> Bool {
        do {
            let next: AccountProfile = try await signed("DELETE", "v1/me/email")
            setProfile(next); pendingEmail = nil; problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    func setEmailPrefs(_ prefs: AccountProfile.EmailPrefs) async -> Bool {
        struct Change: Encodable { let emailPrefs: AccountProfile.EmailPrefs }
        do {
            let next: AccountProfile = try await signed("PATCH", "v1/me", body: Change(emailPrefs: prefs))
            setProfile(next); problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    /// Picks up changes made elsewhere, such as an address confirmed from the email's link.
    func refreshProfile() async {
        guard profile != nil, let next: AccountProfile = try? await signed("GET", "v1/me") else { return }
        guard next.id == profile?.id else { return }
        setProfile(next)
        if next.email != nil, next.email == pendingEmail { pendingEmail = nil }
    }

    func rename(to name: String) async -> Bool {
        struct Change: Encodable { let displayName: String? }
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let token = try await validToken()
            let profile: AccountProfile = try await api!.send("PATCH", "v1/me", body: Change(displayName: clean.isEmpty ? nil : clean), token: token)
            setProfile(profile); problem = nil
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    // MARK: Sessions

    private func store(access: String, refresh: String, expiresIn: Double) {
        accessToken = access
        accessExpiry = Date().addingTimeInterval(expiresIn)
        AccountKeychain.write(refresh)
    }

    private func setProfile(_ next: AccountProfile) {
        profile = next
        defaults.set(try? JSONEncoder().encode(next), forKey: "account.profile")
    }

    private func endSession(keepProblem: Bool) {
        pendingSync?.cancel()
        if let ledgerURL { try? FileManager.default.removeItem(at: ledgerURL) }
        AccountKeychain.write(nil)
        defaults.removeObject(forKey: "account.profile")
        accessToken = nil; accessExpiry = .distantPast
        profile = nil; syncOn = false; lastSync = nil; pendingEmail = nil
        if !keepProblem { problem = nil }
    }

    /// An access token good for at least another minute, refreshing the session when needed.
    private func validToken() async throws -> String {
        if let accessToken, accessExpiry.timeIntervalSinceNow > 60 { return accessToken }
        // One refresh at a time: the service accepts each refresh token once, so a second
        // request with the same token would end the session.
        if let refreshing { return try await refreshing.value }
        let task = Task { try await refreshSession() }
        refreshing = task
        defer { refreshing = nil }
        return try await task.value
    }
    private var refreshing: Task<String, Error>?

    private func refreshSession() async throws -> String {
        guard let api else { throw AccountError.unavailable }
        guard let refresh = AccountKeychain.read() else { throw AccountError.signedOut }
        struct Request: Encodable { let refreshToken: String }
        struct Response: Decodable { let accessToken: String; let refreshToken: String; let expiresIn: Double }
        do {
            let response: Response = try await api.send("POST", "v1/session/refresh", body: Request(refreshToken: refresh))
            store(access: response.accessToken, refresh: response.refreshToken, expiresIn: response.expiresIn)
            return response.accessToken
        } catch AccountError.server(let status, _, _) where status == 401 {
            // The session ended elsewhere: signed out, deleted, or a token was reused.
            endSession(keepProblem: true)
            problem = AccountError.signedOut.localizedDescription
            throw AccountError.signedOut
        }
    }

    // MARK: Journal sync

    /// Syncs soon, folding quick successive edits into one sync.
    func scheduleSync(after seconds: Double = 2) {
        guard profile != nil, storage != nil else { return }
        // With journal sync off, a public profile's awards still follow the journal.
        guard syncOn else { schedulePublish(after: seconds); return }
        pendingSync?.cancel()
        pendingSync = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await self?.syncNow()
        }
    }

    /// Downloads changes from the service, merges them into the journal (which also carries them
    /// to iCloud), then uploads what the service doesn't have. Safe to repeat at any time.
    func syncNow() async {
        guard syncOn, !syncing, let api, let storage, let ledgerURL, let account = profile?.id else { return }
        syncing = true
        #if os(iOS)
        // Lets a sync started just before the app is closed finish instead of being cut off.
        let background = UIApplication.shared.beginBackgroundTask(withName: "Journal sync")
        defer { if background != .invalid { UIApplication.shared.endBackgroundTask(background) } }
        #endif
        defer { syncing = false }
        var ledger = SyncLedger.load(from: ledgerURL, accountID: account)
        struct Page: Decodable { let items: [SyncChange]; let cursor: Int64; let more: Bool }
        struct Upload: Encodable { let changes: [SyncChange] }
        struct Result: Decodable { let applied: [String]; let kept: [String]; let full: [String]? }
        do {
            var more = true, merged = false
            while more {
                let page: Page = try await api.send("GET", "v1/journal", query: [URLQueryItem(name: "since", value: String(ledger.cursor))],
                                                    token: try await validToken())
                let byKey = Dictionary(page.items.map { ($0.key, $0) }, uniquingKeysWith: { $0.isNewer(than: $1) ? $0 : $1 })
                let matched = try storage.merge(remote: page.items)
                for key in matched { ledger.confirmed[key] = byKey[key]?.revision }
                merged = merged || !page.items.isEmpty
                ledger.cursor = page.cursor; more = page.more
                try ledger.save(to: ledgerURL)
            }
            if merged { onMerged() }
            // An item over the service's size limit (only a very long note can reach it) stays on
            // this device and in iCloud rather than blocking everything else.
            let pending = ledger.pending(in: try storage.syncChanges()).filter(\.fitsService)
            var full = false
            for batch in SyncChange.batches(pending) {
                let revisions = Dictionary(uniqueKeysWithValues: batch.map { ($0.key, $0.revision) })
                do {
                    let result: Result = try await api.send("POST", "v1/journal", body: Upload(changes: batch), token: try await validToken())
                    // Kept means the service already has this change or a newer one, which the
                    // next download brings here.
                    for key in result.applied + result.kept { ledger.confirmed[key] = revisions[key] }
                    full = full || !(result.full ?? []).isEmpty
                } catch let error as AccountError where error.code == "journal_full" { full = true }
                try ledger.save(to: ledgerURL)
            }
            ledger.lastSync = Date(); lastSync = ledger.lastSync
            try ledger.save(to: ledgerURL)
            problem = full ? "Your RivSpotter journal is full, so new visits are saved only on this device and in iCloud." : nil
            waitingForNetwork = false; offlineRetries = 0
            await publishAwards()
        } catch AccountError.signedOut {
            // endSession has already explained it.
        } catch AccountError.offline {
            // Usually brief (the app was just opened or closed, or the signal dropped): retry on
            // its own, and only say something if it keeps failing.
            waitingForNetwork = true
            offlineRetries += 1
            if offlineRetries >= 3 { problem = AccountError.offline.localizedDescription }
            let delays: [Double] = [15, 60, 300]
            scheduleSync(after: delays[min(offlineRetries - 1, delays.count - 1)])
        } catch { problem = error.localizedDescription }
    }
}
