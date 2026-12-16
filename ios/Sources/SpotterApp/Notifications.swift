import SwiftUI
import Combine
import UserNotifications
#if canImport(UIKit)
import UIKit
#endif
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// Notification choices on this device. New places near Base Camp, news about the person's posts
/// and the moderation queue come from the RivSpotter service and need an account; award notices
/// are made on this device as awards are earned.
@MainActor
final class PushNotifications: ObservableObject {
    enum Topic: String, CaseIterable, Identifiable {
        case nearby, posts, awards, moderation
        var id: String { rawValue }
        /// Sent by the service, so it needs an account and this device's token.
        var isRemote: Bool { self != .awards }
        var title: String {
            switch self {
            case .nearby: "New Places Near Base Camp"
            case .posts: "Updates About My Posts"
            case .awards: "Awards I Earn"
            case .moderation: "Moderation Queue"
            }
        }
        var symbol: String {
            switch self {
            case .nearby: "tent.fill"
            case .posts: "text.bubble.fill"
            case .awards: "rosette"
            case .moderation: "flag.fill"
            }
        }
        var color: Color {
            switch self {
            case .nearby: .brown
            case .posts: .blue
            case .awards: .orange
            case .moderation: .red
            }
        }
    }

    /// What the service was last told for this device and account.
    private struct Registration: Codable, Equatable {
        let account: String
        let token: String
        let nearby, posts, moderation: Bool
        let latitude, longitude: Double?
        var anyOn: Bool { nearby || posts || moderation }
    }

    static let shared = PushNotifications()
    static let deniedNotice = "Notifications are off for RivSpotter. You can allow them in Settings."

    @Published private(set) var topics: Set<Topic>
    @Published private(set) var notice: String?
    /// A notification the person tapped, for the root view to open.
    @Published var opened: URL?

    private var deviceToken: String?
    private var registered: Registration?
    private var syncing = false, syncAgain = false
    private weak var account: AccountSession?
    private weak var store: SpotterStore?
    private var watchers: Set<AnyCancellable> = []
    private let defaults = UserDefaults.standard

    private init() {
        topics = Set((defaults.stringArray(forKey: "push.topics") ?? []).compactMap(Topic.init(rawValue:)))
        registered = defaults.data(forKey: "push.registered").flatMap { try? JSONDecoder().decode(Registration.self, from: $0) }
    }

    /// Connects the account and journal: a sign-in, a new Base Camp or a newly earned award each
    /// update what this device gets.
    func attach(store: SpotterStore, account: AccountSession) {
        self.store = store; self.account = account
        account.$profile
            .map { profile in profile.map { "\($0.id)|\($0.isModerator)" } }
            .removeDuplicates()
            .sink { [weak self] key in
                guard let self else { return }
                if key == nil { self.forgetRegistration() } else { Task { await self.sync() } }
            }.store(in: &watchers)
        store.$journal.combineLatest(store.$trips, store.$places, store.$ready)
            .debounce(for: .seconds(1), scheduler: RunLoop.main)
            .sink { [weak self] _ in
                guard let self else { return }
                self.checkAwards()
                Task { await self.sync() }
            }.store(in: &watchers)
    }

    func isOn(_ topic: Topic) -> Bool {
        guard topics.contains(topic) else { return false }
        if topic.isRemote { return account?.profile != nil }
        return true
    }

    /// Whether the topic can be turned on now, with the reason when it can't.
    func blocker(for topic: Topic) -> String? {
        if topic.isRemote, account?.profile == nil { return "Sign in on the You tab first." }
        if topic == .nearby, baseCampCoordinate == nil { return "Choose a Base Camp first." }
        return nil
    }

    func set(_ topic: Topic, _ on: Bool) async {
        notice = nil
        if on {
            if let reason = blocker(for: topic) { notice = reason; return }
            guard await authorize() else { notice = Self.deniedNotice; return }
            if topic == .awards { rememberAwards() }
            topics.insert(topic)
        } else {
            topics.remove(topic)
        }
        defaults.set(topics.map(\.rawValue).sorted(), forKey: "push.topics")
        await sync()
    }

    /// At launch: asks iOS for this device's token again (it can change) when anything sent by the
    /// service is on and notifications are allowed. Never shows the permission prompt.
    func start() {
        #if os(iOS)
        // A turned-off choice the service hasn't heard yet needs the token too. iOS gives a token
        // whether or not notifications are allowed.
        if registered?.anyOn == true { UIApplication.shared.registerForRemoteNotifications(); return }
        guard topics.contains(where: \.isRemote) else { return }
        Task {
            let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
            guard [.authorized, .provisional, .ephemeral].contains(status) else { return }
            UIApplication.shared.registerForRemoteNotifications()
        }
        #endif
    }

    func didRegister(token: Data) {
        deviceToken = token.map { String(format: "%02x", $0) }.joined()
        Task { await sync() }
    }

    private func authorize() async -> Bool {
        let center = UNUserNotificationCenter.current()
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: break
        case .notDetermined:
            guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else { return false }
        default: return false
        }
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        #endif
        return true
    }

    // MARK: The service

    /// Base Camp as the service gets it: rounded to two decimal places, about a kilometer.
    private var baseCampCoordinate: (latitude: Double, longitude: Double)? {
        guard let place = store?.baseCamp, let lat = place.latitude, let lon = place.longitude else { return nil }
        return ((lat * 100).rounded() / 100, (lon * 100).rounded() / 100)
    }

    /// Tells the service what this device wants when it has changed. A device that never turned
    /// anything on is never registered.
    func sync() async {
        if syncing { syncAgain = true; return }
        syncing = true
        repeat {
            syncAgain = false
            await sendRegistration()
        } while syncAgain
        syncing = false
    }

    private func sendRegistration() async {
        guard let account, let profile = account.profile, let deviceToken else { return }
        let camp = topics.contains(.nearby) ? baseCampCoordinate : nil
        let next = Registration(account: profile.id, token: deviceToken, nearby: camp != nil,
                                posts: topics.contains(.posts), moderation: topics.contains(.moderation) && profile.isModerator,
                                latitude: camp?.latitude, longitude: camp?.longitude)
        guard next != registered else { return }
        if !next.anyOn, registered?.account != profile.id || registered?.token != deviceToken { return }
        struct Coordinate: Encodable { let latitude: Double; let longitude: Double }
        struct Topics: Encodable { let nearby: Bool; let posts: Bool; let moderation: Bool }
        struct Body: Encodable { let token: String; let environment: String; let topics: Topics; let basecamp: Coordinate? }
        struct Response: Decodable { let id: String }
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        do {
            let _: Response = try await account.signed("POST", "v1/me/devices", body: Body(
                token: deviceToken, environment: environment,
                topics: Topics(nearby: next.nearby, posts: next.posts, moderation: next.moderation),
                basecamp: camp.map { Coordinate(latitude: $0.latitude, longitude: $0.longitude) }))
            registered = next
            defaults.set(try? JSONEncoder().encode(next), forKey: "push.registered")
            if notice != Self.deniedNotice { notice = nil }
        } catch {
            // Tried again at the next launch, sign-in or change.
            notice = "Couldn’t update notifications with RivSpotter. \(error.localizedDescription)"
        }
    }

    /// Signing out or deleting the account removes this device from it on the service.
    private func forgetRegistration() {
        registered = nil
        defaults.removeObject(forKey: "push.registered")
    }

    // MARK: Awards, made on this device

    private var knownAwards: Set<String>? {
        get { defaults.stringArray(forKey: "push.knownAwards").map(Set.init) }
        set { defaults.set(newValue.map { Array($0).sorted() }, forKey: "push.knownAwards") }
    }

    private func rememberAwards() {
        guard let store, store.ready, !store.places.isEmpty else { return }
        knownAwards = Set(store.earnedAwards.map(\.id))
    }

    /// Announces awards earned since the last check. The first check only records what's earned,
    /// and awards earned more than a day ago (brought in by sync) pass quietly.
    private func checkAwards() {
        guard let store, store.ready, !store.places.isEmpty else { return }
        let earned = store.earnedAwards
        guard let known = knownAwards else { knownAwards = Set(earned.map(\.id)); return }
        let fresh = earned.filter { !known.contains($0.id) }
        knownAwards = known.union(earned.map(\.id))
        guard topics.contains(.awards), !fresh.isEmpty else { return }
        let definitions = Dictionary(uniqueKeysWithValues: store.awardDefinitions.map { ($0.id, $0) })
        for award in fresh.filter({ $0.earnedAt.timeIntervalSinceNow > -86_400 }).prefix(3) {
            guard let definition = definitions[award.id] else { continue }
            let content = UNMutableNotificationContent()
            content.title = "New Award: \(definition.name)"
            content.body = definition.detail
            content.sound = .default
            content.threadIdentifier = "awards"
            content.userInfo = ["route": "awards"]
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "award-\(award.id)", content: content, trigger: nil))
        }
    }

    // MARK: Taps

    /// The screen a notification opens: a place, the Moderation Queue or Awards.
    func open(placeID: String?, route: String?) {
        if let place = placeID, !place.isEmpty, place.count < 80,
           let encoded = place.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
            opened = URL(string: "rivspotter://place/\(encoded)")
        } else if let route, ["moderation", "awards"].contains(route) {
            opened = URL(string: "rivspotter://\(route)")
        }
    }
}

#if os(iOS)
/// Shows notifications while the app is open, and opens what a tapped one points to.
final class NotificationHandler: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationHandler()
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let place = info["placeId"] as? String, route = info["route"] as? String
        await MainActor.run { PushNotifications.shared.open(placeID: place, route: route) }
    }
}

/// The Notifications section of Settings.
struct NotificationsSection: View {
    @ObservedObject var push: PushNotifications
    @ObservedObject var account: AccountSession
    @EnvironmentObject private var store: SpotterStore
    @State private var working: PushNotifications.Topic?
    var body: some View {
        Section {
            ForEach(shown) { topic in
                Toggle(isOn: Binding(get: { push.isOn(topic) }, set: { on in
                    Task { working = topic; await push.set(topic, on); working = nil }
                })) {
                    Label { Text(topic.title).font(.body.weight(.semibold)) } icon: {
                        IconTile(symbol: topic.symbol, color: topic.color, size: 28)
                    }
                }
                .disabled(working != nil || (topic.isRemote && account.profile == nil))
            }
            if let notice = push.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary)
                if notice == PushNotifications.deniedNotice, let url = URL(string: UIApplication.openSettingsURLString) {
                    Link("Open Settings", destination: url)
                }
            }
        } header: { Text("Notifications") } footer: { Text(footer) }
    }
    private var shown: [PushNotifications.Topic] {
        PushNotifications.Topic.allCases.filter { $0 != .moderation || account.profile?.isModerator == true }
    }
    private var footer: String {
        guard account.profile != nil else {
            return "Award notices come from this device. Sign in on the You tab for new places near Base Camp and news about your reviews and photos."
        }
        return "New places are those that open within 50 miles of Base Camp. For them, RivSpotter keeps Base Camp rounded to about a kilometer. Award notices come from this device."
    }
}
#endif
