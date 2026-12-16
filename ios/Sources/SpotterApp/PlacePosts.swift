import SwiftUI
import PhotosUI
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// A place's reviews and photos: what's loaded, and the actions on them.
@MainActor
final class PlacePosts: ObservableObject {
    @Published private(set) var posts: [CommunityPost]?
    @Published private(set) var failed = false
    @Published private(set) var busy = false
    @Published var problem: String?
    let placeID: String
    /// Posts and deletions made here, so a read that started before one of them can't undo it.
    private var edits = 0
    /// Places opened recently keep their posts for a minute, so going back and forth doesn't reload.
    private static var cache: [String: (at: Date, posts: [CommunityPost])] = [:]

    init(placeID: String) {
        self.placeID = placeID
        posts = Self.cache[placeID]?.posts
    }
    private var path: String { "v1/places/\(placeID)/posts" }

    func load(account: AccountSession, force: Bool = false) async {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "ScreenshotPosts") { posts = Self.samples(placeID); return }
        #endif
        if !force, let hit = Self.cache[placeID], Date().timeIntervalSince(hit.at) < 60 { posts = hit.posts; return }
        guard let api = account.communityAPI else { return }
        struct List: Decodable { let posts: [CommunityPost] }
        let before = edits
        do {
            let list: List = try await api.send("GET", path)
            // A post or deletion made while this read was out is newer: keep it, read again next time.
            guard edits == before else { Self.cache[placeID]?.at = .distantPast; return }
            set(list.posts); failed = false
        } catch { if posts == nil { failed = true } }
    }
    private func set(_ next: [CommunityPost]) {
        posts = next
        Self.cache[placeID] = (Date(), next)
    }

    func postReview(_ text: String, account: AccountSession) async -> Bool {
        struct Body: Encodable { let kind = "review"; let text: String }
        return await create(account: account) { try await account.signed("POST", self.path, body: Body(text: text)) }
    }

    func postPhoto(_ jpeg: Data, caption: String, account: AccountSession) async -> Bool {
        struct Ask: Encodable { let contentType = "image/jpeg"; let bytes: Int }
        struct Slot: Decodable { let photoKey: String; let uploadUrl: String; let uploadHeaders: [String: String]? }
        struct Body: Encodable { let kind = "photo"; let photoKey: String; let text: String }
        return await create(account: account) {
            let slot: Slot = try await account.signed("POST", "v1/photos/upload", body: Ask(bytes: jpeg.count))
            guard let url = URL(string: slot.uploadUrl) else { throw AccountError.unavailable }
            try await CommunityAPI.upload(jpeg, to: url, headers: slot.uploadHeaders ?? ["Content-Type": "image/jpeg"])
            return try await account.signed("POST", self.path, body: Body(photoKey: slot.photoKey, text: caption))
        }
    }

    private func create(account: AccountSession, _ work: () async throws -> CommunityPost) async -> Bool {
        busy = true; problem = nil
        defer { busy = false }
        do {
            let post = try await work()
            edits += 1
            set([post] + (posts ?? []).filter { $0.id != post.id })
            // The list may be missing others' posts (a failed or older read): read it fresh next time.
            Self.cache[placeID]?.at = .distantPast
            failed = false
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    func report(_ post: CommunityPost, reason: ReportReason, account: AccountSession) async -> Bool {
        struct Body: Encodable { let reason: String }
        struct Done: Decodable { let reported: Bool }
        do { let _: Done = try await account.signed("POST", "v1/posts/\(post.id)/report", body: Body(reason: reason.rawValue)); return true }
        catch { problem = error.localizedDescription; return false }
    }

    func delete(_ post: CommunityPost, account: AccountSession) async {
        do {
            try await account.signedNoContent("DELETE", "v1/posts/\(post.id)")
            edits += 1
            set((posts ?? []).filter { $0.id != post.id })
        } catch { problem = error.localizedDescription }
    }

    #if DEBUG
    static func samples(_ placeID: String) -> [CommunityPost] {
        let now = Date().timeIntervalSince1970 * 1000
        return [
            CommunityPost(id: "aaaaaaaa-1111-4111-8111-111111111111", placeId: placeID, kind: "review",
                          text: "Friendly staff and a quick demo drive. Parking is in the back lot.", createdAt: now - 3_600_000, photoUrl: nil,
                          author: .init(id: "other", name: "Trail Fox", isPublic: true)),
            CommunityPost(id: "bbbbbbbb-1111-4111-8111-111111111111", placeId: placeID, kind: "review",
                          text: "Lounge has good coffee while you wait.", createdAt: now - 86_400_000, photoUrl: nil,
                          author: .init(id: "me", name: "Zak")),
        ]
    }
    #endif
}

/// The Reviews & Photos card on a place.
struct PlacePostsCard: View {
    let place: Place
    @EnvironmentObject private var account: AccountSession
    @Environment(\.colorScheme) private var scheme
    @StateObject private var model: PlacePosts
    @State private var draft = ""
    @State private var pick: PhotosPickerItem?
    @State private var pendingPhoto: PendingPhoto?
    @State private var deleting: CommunityPost?
    @State private var thanks = false
    @State private var profile: ProfileRequest?
    @FocusState private var writing: Bool
    private var palette: GuidePalette { .init(scheme: scheme) }

    init(place: Place) {
        self.place = place
        _model = StateObject(wrappedValue: PlacePosts(placeID: place.id))
    }

    var body: some View {
        InfoCard(title: "Reviews & Photos", symbol: "camera.fill", color: .purple) {
            composer
            if let problem = model.problem {
                Text(problem).font(.footnote).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
            if let posts = model.posts {
                if posts.isEmpty {
                    Text("No reviews or photos yet.").font(.subheadline).foregroundStyle(palette.secondary)
                } else {
                    ForEach(posts) { post in
                        PostRow(post: post, mine: post.author?.id == account.profile?.id, signedIn: account.profile != nil,
                                openProfile: { profile = ProfileRequest(id: $0) },
                                report: { reason in Task { if await model.report(post, reason: reason, account: account) { thanks = true } } },
                                delete: { deleting = post })
                        if post.id != posts.last?.id { Divider() }
                    }
                }
            } else if model.failed {
                Text("Reviews and photos couldn’t load. Try again later.").font(.subheadline).foregroundStyle(palette.secondary)
            } else {
                ProgressView().frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .task(id: account.profile?.id) { await model.load(account: account) }
        .onChange(of: pick) { _, item in
            guard let item else { return }
            pick = nil
            Task {
                guard let data = try? await item.loadTransferable(type: Data.self), let jpeg = PhotoPreparation.jpeg(from: data) else {
                    model.problem = "That photo couldn’t be read. Try another one."; return
                }
                model.problem = nil
                pendingPhoto = PendingPhoto(jpeg: jpeg)
            }
        }
        .sheet(item: $pendingPhoto) { photo in
            PhotoPostSheet(photo: photo, busy: model.busy, problem: model.problem) { caption in
                Task { if await model.postPhoto(photo.jpeg, caption: caption, account: account) { pendingPhoto = nil } }
            }
            .presentationDetents([.medium, .large])
        }
        .confirmationDialog("Delete This Post?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { post in
            Button("Delete Post", role: .destructive) { Task { await model.delete(post, account: account) } }
        } message: { _ in Text("This can’t be undone.") }
        .sheet(item: $profile) { request in
            PublicProfileSheet(userID: request.id, api: account.communityAPI)
                .presentationDetents([.medium, .large])
        }
        .alert("Thanks for the Report", isPresented: $thanks) { Button("OK", role: .cancel) {} } message: {
            Text("A moderator will take a look.")
        }
    }

    @ViewBuilder private var composer: some View {
        if account.available {
            if account.profile != nil {
                TextField("What should other drivers know about this place?", text: $draft, axis: .vertical)
                    .lineLimit(3...8).focused($writing)
                    .padding(10).background(palette.paper, in: RoundedRectangle(cornerRadius: 10))
                    .disabled(model.busy)
                HStack(spacing: 10) {
                    Button(model.busy ? "Posting…" : "Post Review") {
                        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !text.isEmpty else { model.problem = "Write something first."; return }
                        Task { if await model.postReview(text, account: account) { draft = ""; writing = false } }
                    }
                    .buttonStyle(.borderedProminent).tint(palette.accent).disabled(model.busy)
                    PhotosPicker(selection: $pick, matching: .images) { Label("Add Photo", systemImage: "camera") }
                        .buttonStyle(.bordered).tint(palette.accent).disabled(model.busy)
                }.font(.subheadline.weight(.semibold))
                Text("Posts appear right away and can be reported. Photos are uploaded without location data.")
                    .font(.caption).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Sign in with Apple on the You tab to add a review or photo.")
                    .font(.subheadline).foregroundStyle(palette.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct PendingPhoto: Identifiable {
    let id = UUID()
    let jpeg: Data
}

/// One review or photo, with Report or Delete in its menu.
private struct PostRow: View {
    let post: CommunityPost
    let mine: Bool
    let signedIn: Bool
    let openProfile: (String) -> Void
    let report: (ReportReason) -> Void
    let delete: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                AvatarView(url: post.author?.avatarUrl, name: post.authorName, size: 28)
                if let author = post.author, author.isPublic {
                    Button { openProfile(author.id) } label: {
                        Text(post.authorName).font(.subheadline.weight(.semibold)).underline()
                    }
                    .buttonStyle(.plain).foregroundStyle(.tint)
                    .accessibilityHint("Opens their profile")
                } else {
                    Text(post.authorName).font(.subheadline.weight(.semibold))
                }
                Spacer(minLength: 8)
                Text(post.created.formatted(date: .abbreviated, time: .omitted)).font(.caption).foregroundStyle(.secondary)
                if signedIn {
                    Menu {
                        if mine {
                            Button("Delete", systemImage: "trash", role: .destructive, action: delete)
                        } else {
                            Menu("Report", systemImage: "flag") {
                                ForEach(ReportReason.allCases) { reason in Button(reason.title) { report(reason) } }
                            }
                        }
                    } label: { Image(systemName: "ellipsis").frame(width: 32, height: 28).contentShape(Rectangle()) }
                        .accessibilityLabel(mine ? "Post options" : "Report this post")
                }
            }
            if let url = post.photoURL {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Rectangle().fill(.quaternary)
                    }
                }
                .frame(maxWidth: .infinity).frame(height: 220).clipShape(RoundedRectangle(cornerRadius: 10))
                .accessibilityLabel(post.text.isEmpty ? "Photo of this place" : "Photo: \(post.text)")
            }
            if !post.text.isEmpty { Text(post.text).font(.subheadline).fixedSize(horizontal: false, vertical: true) }
        }.padding(.vertical, 2)
    }
}

/// Preview, caption and Post for a chosen photo.
private struct PhotoPostSheet: View {
    let photo: PendingPhoto
    let busy: Bool
    /// Why the last try failed, shown here so the person can fix the caption or try again.
    let problem: String?
    let post: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var caption = ""
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let image = PlatformImage(data: photo.jpeg) {
                        Image(platformImage: image).resizable().scaledToFit().frame(maxHeight: 260)
                            .frame(maxWidth: .infinity).accessibilityLabel("Selected photo")
                    }
                }
                Section {
                    TextField("Caption (Optional)", text: $caption, axis: .vertical).lineLimit(1...3)
                } footer: { Text("Uploaded without location or camera data.") }
                if let problem { Section { Text(problem).foregroundStyle(.orange) } }
            }
            .navigationTitle("Add Photo").inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Posting…" : "Post") { post(caption.trimmingCharacters(in: .whitespacesAndNewlines)) }.disabled(busy)
                }
            }
        }
    }
}

#if canImport(UIKit)
typealias PlatformImage = UIImage
extension Image { init(platformImage: UIImage) { self.init(uiImage: platformImage) } }
#elseif canImport(AppKit)
typealias PlatformImage = NSImage
extension Image { init(platformImage: NSImage) { self.init(nsImage: platformImage) } }
#endif

/// Reported posts, for moderators: keep a post (live again) or remove it.
struct ModerationQueueView: View {
    @EnvironmentObject private var account: AccountSession
    @EnvironmentObject private var store: SpotterStore
    @State private var posts: [CommunityPost]?
    @State private var problem: String?
    @State private var working: String?
    @State private var removing: CommunityPost?
    var body: some View {
        List {
            if let problem { Section { Text(problem).foregroundStyle(.orange) } }
            if let posts {
                if posts.isEmpty { Text("Nothing to review.").foregroundStyle(.secondary) }
                ForEach(posts) { post in
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(post.authorName).font(.subheadline.weight(.semibold))
                                Spacer()
                                Text(post.created.formatted(date: .abbreviated, time: .omitted)).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(summary(post)).font(.caption).foregroundStyle(.secondary)
                            if let url = post.photoURL {
                                AsyncImage(url: url) { $0.resizable().scaledToFit() } placeholder: { Rectangle().fill(.quaternary).frame(height: 160) }
                                    .frame(maxHeight: 240).clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                            if !post.text.isEmpty { Text(post.text).font(.subheadline) }
                        }
                        HStack {
                            Button("Keep") { decide(post, "keep") }
                            Spacer()
                            Button("Remove", role: .destructive) { removing = post }
                        }.buttonStyle(.borderless).disabled(working == post.id)
                    }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle("Moderation Queue").inlineNavigationTitle()
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog("Remove This Post for Good?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
                            titleVisibility: .visible, presenting: removing) { post in
            Button("Remove Post", role: .destructive) { decide(post, "remove") }
        }
    }
    private func summary(_ post: CommunityPost) -> String {
        let place = store.place(id: post.placeId)?.guideName ?? "Place \(post.placeId)"
        let reports = post.reports ?? 0
        let reasons = Array(Set((post.reasons ?? []).map(ReportReason.title(for:)))).sorted()
        return ([place, post.status == "hidden" ? "Hidden" : "Live", "\(reports) \(reports == 1 ? "report" : "reports")"] + (reasons.isEmpty ? [] : [reasons.joined(separator: ", ")]))
            .joined(separator: " · ")
    }
    private func load() async {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "ScreenshotPosts") {
            var sample = PlacePosts.samples("2")[0]; sample.status = "hidden"; sample.reports = 3; sample.reasons = ["spam", "offensive", "spam"]
            posts = [sample]; return
        }
        #endif
        struct Queue: Decodable { let posts: [CommunityPost] }
        do { posts = (try await account.signed("GET", "v1/moderation/queue") as Queue).posts; problem = nil }
        catch { problem = error.localizedDescription }
    }
    private func decide(_ post: CommunityPost, _ action: String) {
        struct Body: Encodable { let action: String }
        struct Done: Decodable { let status: String }
        working = post.id
        Task {
            defer { working = nil }
            do { let _: Done = try await account.signed("POST", "v1/moderation/posts/\(post.id)", body: Body(action: action)) }
            catch {
                // The decision wasn't applied: say so and leave the queue as it is.
                problem = error.localizedDescription
                return
            }
            await load()
        }
    }
}

struct ProfileRequest: Identifiable { let id: String }

/// A post author's public profile: their name and the awards they've earned. A profile that has
/// gone private, or an account being deleted, reads as not available.
struct PublicProfileSheet: View {
    let userID: String
    let api: CommunityAPI?
    @Environment(\.dismiss) private var dismiss
    @State private var state: LoadState = .loading
    private let definitions: [AwardDefinition] = (try? Awards.bundled()) ?? []

    enum LoadState { case loading, loaded(PublicProfile), missing, failed }

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(title).inlineNavigationTitle()
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .task(id: userID) { await load() }
    }

    private var title: String {
        if case .loaded(let profile) = state { return profile.name }
        return "Profile"
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .missing:
            unavailable("This member’s profile isn’t public.")
        case .failed:
            unavailable("The profile couldn’t load. Try again later.")
        case .loaded(let profile):
            let earned = profile.earned(in: definitions)
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        AvatarView(url: profile.avatarUrl, name: profile.name, size: 72).padding(.bottom, 6)
                        Text(profile.name).font(.title2.weight(.bold))
                        if profile.displayName?.isEmpty == false {
                            Text(profile.alias).font(.subheadline).foregroundStyle(.secondary)
                        }
                        if let since = profile.memberSinceDate {
                            Text("Member Since \(since.formatted(.dateTime.month(.wide).year()))")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 4)
                }
                if let handle = profile.handle, let url = URL(string: "\(PublicPage.host)/u/\(handle)") {
                    Section { Link(destination: url) { Label("View Public Page", systemImage: "safari") } }
                }
                // Awards are an opt-in section of the page; none shared means no Awards section.
                if !earned.isEmpty { Section {
                    ForEach(earned, id: \.award.id) { item in
                        HStack(spacing: 12) {
                            Image(systemName: item.award.symbol).font(.title3).foregroundStyle(.white)
                                .frame(width: 40, height: 40)
                                .background(.orange, in: RoundedRectangle(cornerRadius: 10))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.award.name).font(.subheadline.weight(.semibold))
                                Text(item.award.detail).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            if let at = item.earnedAt {
                                Text(at.formatted(date: .abbreviated, time: .omitted)).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text("Awards")
                } footer: {
                    Text("\(earned.count) of \(definitions.count) Earned")
                } }
            }
        }
    }

    private func unavailable(_ message: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: "person.crop.circle.badge.questionmark").font(.largeTitle).foregroundStyle(.secondary)
            Text("Profile Not Available").font(.headline)
            Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func load() async {
        guard let api else { state = .failed; return }
        do {
            let profile: PublicProfile = try await api.send("GET", "v1/profiles/\(userID)")
            state = .loaded(profile)
        } catch AccountError.server(status: 404, code: _, message: _) {
            state = .missing
        } catch {
            state = .failed
        }
    }
}

/// A profile picture, or the name's first letter on the accent color when there isn't one (or it
/// hasn't loaded). Decorative: the name is always shown beside it.
struct AvatarView: View {
    let url: String?
    let name: String
    var size: CGFloat = 28
    var body: some View {
        ZStack {
            Circle().fill(.tint)
            Text(String(name.prefix(1)).uppercased())
                .font(.system(size: size * 0.42, weight: .bold)).foregroundStyle(.white)
            if let url, let link = URL(string: url) {
                AsyncImage(url: link) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() }
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}
