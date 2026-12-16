import SwiftUI
import PhotosUI
import AuthenticationServices
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// The account card at the top of the You tab: Sign in with Apple when signed out, then the
/// account name and journal sync status.
struct AccountCard: View {
    @EnvironmentObject private var account: AccountSession
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @State private var showSettings = false
    private var palette: GuidePalette { .init(scheme: scheme) }
    var body: some View {
        if account.available {
            VStack(alignment: .leading, spacing: 10) {
                if let profile = account.profile {
                    HStack(spacing: 12) {
                        AvatarView(url: profile.avatarUrl, name: profile.shownName, size: 40)
                            // Picture links last an hour, so fetch fresh ones whenever the card appears.
                            .task(id: profile.id) { await account.refreshProfile() }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(profile.shownName).font(.headline)
                            Text(status).font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        Button("Account") { showSettings = true }.font(.subheadline.weight(.semibold))
                    }
                    if account.askToSync {
                        // Asked once after the first sign-in on a device, before anything is uploaded.
                        Text("Sync your visits, notes, saved places and Base Camp to your account, so they appear on the website and your other devices? Your iCloud copy stays as it is.")
                            .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 10) {
                            Button("Sync My Journal") { account.setSync(true) }.buttonStyle(.borderedProminent)
                            Button("Not Now") { account.setSync(false) }.buttonStyle(.bordered)
                        }.font(.subheadline.weight(.semibold)).tint(palette.accent)
                    } else if !account.syncOn {
                        Button("Turn On Journal Sync") { account.setSync(true) }
                            .font(.subheadline.weight(.semibold))
                    }
                } else {
                    Text("RivSpotter Account").font(.headline)
                    Text("Optional. Sign in to sync your visits, saved places and Base Camp with the RivSpotter website and your other devices. Your journal stays private.")
                        .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    SignInWithAppleButton(.signIn, onRequest: account.prepare, onCompletion: { result in
                        Task { await account.complete(result) }
                    })
                    .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
                    .frame(height: 46).clipShape(RoundedRectangle(cornerRadius: 12))
                }
                if let problem = account.problem {
                    Text(problem).font(.footnote).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                }
                if let date = account.deletionNotice {
                    Text("Your account is scheduled for deletion on \(date.formatted(date: .long, time: .omitted)). Sign in again before then to keep it.")
                        .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            .sheet(isPresented: $showSettings) { AccountSettingsView().spotterEnvironment(store) }
            #if DEBUG
            // Screenshots: `-ScreenshotAccount YES` opens Account Settings.
            .task {
                guard UserDefaults.standard.bool(forKey: "ScreenshotAccount") else { return }
                try? await Task.sleep(for: .seconds(2)); showSettings = true
            }
            #endif
        }
    }
    private var status: String {
        if !account.syncOn { return "Journal Sync Is Off" }
        if account.syncing { return "Syncing…" }
        if account.waitingForNetwork { return "Waiting for a Connection" }
        if let date = account.lastSync { return "Synced \(date.formatted(.relative(presentation: .named)))" }
        return "Journal Sync Is On"
    }
}

/// Name, journal sync, sign out and account deletion.
struct AccountSettingsView: View {
    @EnvironmentObject private var account: AccountSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var name = ""
    @State private var email = ""
    @State private var confirmDelete = false
    @State private var working = false
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var choosingPhoto = false
    var body: some View {
        NavigationStack {
            Form {
                if let profile = account.profile {
                    Section {
                        VStack(spacing: 6) {
                            AvatarView(url: profile.avatarUrl, name: profile.shownName, size: 96)
                                .overlay(alignment: .bottomTrailing) {
                                    Image(systemName: "camera.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
                                        .frame(width: 30, height: 30).background(Circle().fill(.tint))
                                        .overlay(Circle().stroke(.background, lineWidth: 3))
                                        .offset(x: 2, y: 2).accessibilityHidden(true)
                                }
                                .overlay { if account.avatarBusy { ProgressView().tint(.white) } }
                            Menu {
                                Button("Choose Photo", systemImage: "photo") { choosingPhoto = true }
                                if profile.avatarUrl != nil {
                                    Button("Remove Photo", systemImage: "trash", role: .destructive) { Task { _ = await account.removeAvatar() } }
                                }
                            } label: {
                                Text(account.avatarBusy ? "Uploading…" : profile.avatarUrl == nil ? "Add Photo" : "Edit Photo")
                                    .font(.body.weight(.semibold)).frame(minHeight: 44)
                            }
                            .disabled(account.avatarBusy)
                        }
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                    } footer: {
                        Text("Optional. Shown next to your reviews and photos and on your public page. Uploaded without location data.")
                            .frame(maxWidth: .infinity, alignment: .center).multilineTextAlignment(.center)
                    }
                    Section {
                        TextField(profile.alias, text: $name)
                        #if os(iOS)
                            .textInputAutocapitalization(.words)
                        #endif
                            .submitLabel(.done).onSubmit(saveName)
                        if name != (profile.displayName ?? "") {
                            Button("Save Name", action: saveName).disabled(working)
                        }
                    } header: { Text("Display Name") } footer: {
                        Text("Optional, 2 to 30 characters. Without one, you appear as \(profile.alias). Your journal is never public.")
                    }
                    Section {
                        Toggle("Sync My Journal", isOn: Binding(get: { account.syncOn }, set: { account.setSync($0) }))
                        if account.syncOn {
                            Button(account.syncing ? "Syncing…" : "Sync Now") { Task { await account.syncNow() } }
                                .disabled(account.syncing)
                        }
                    } footer: {
                        Text("Visits, notes, saved places and Base Camp sync with your account. Your iCloud copy stays as it is.")
                    }
                    Section {
                        NavigationLink { PublicPageSettingsView() } label: {
                            LabeledContent("Public Page", value: profile.isPublic ? "On" : "Off")
                        }
                    } footer: {
                        Text("A page you can share, with your name, picture and only the sections you choose.")
                    }
                    emailSection(profile)
                    if profile.isModerator {
                        Section {
                            NavigationLink { ModerationQueueView() } label: { Label("Moderation Queue", systemImage: "flag") }
                        } footer: { Text("Reported reviews and photos. Three reports hide a post until a moderator keeps or removes it.") }
                    }
                    if let problem = account.problem { Section { Text(problem).foregroundStyle(.orange) } }
                    Section {
                        Button("Sign Out") { Task { working = true; await account.signOut(); working = false; dismiss() } }
                            .disabled(working || account.avatarBusy)
                    } footer: { Text("Signing out keeps your journal on this device and in iCloud.") }
                    Section {
                        Button("Delete Account", role: .destructive) { confirmDelete = true }.disabled(working)
                    } footer: {
                        Text("Your account and its synced journal are hidden at once and permanently deleted after 30 days. Sign in again within 30 days to restore it. Your journal on this device and in iCloud isn’t deleted.")
                    }
                }
            }
            .photosPicker(isPresented: $choosingPhoto, selection: $pickedPhoto, matching: .images)
            .onChange(of: pickedPhoto) { _, item in
                guard let item else { return }
                pickedPhoto = nil
                Task {
                    guard let data = try? await item.loadTransferable(type: Data.self),
                          let jpeg = PhotoPreparation.avatarJPEG(from: data) else { return }
                    _ = await account.setAvatar(jpeg)
                }
            }
            .navigationTitle("Account").inlineNavigationTitle()
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .onAppear { name = account.profile?.displayName ?? "" }
            .task { await account.refreshProfile() }
            .onChange(of: scenePhase) { _, phase in
                // Back from Mail or Safari after opening the confirmation link.
                if phase == .active { Task { await account.refreshProfile() } }
            }
            .confirmationDialog("Delete Your RivSpotter Account?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete Account", role: .destructive) {
                    Task {
                        working = true
                        if await account.deleteAccount() { dismiss() }
                        working = false
                    }
                }
            } message: {
                Text("It’s permanently deleted after 30 days. Sign in again before then to restore it.")
            }
        }
    }
    @ViewBuilder private func emailSection(_ profile: AccountProfile) -> some View {
        Section {
            if let address = profile.email {
                Text(address)
                let prefs = profile.emailPrefs ?? .init(posts: true, account: true)
                Toggle("Updates About My Posts", isOn: Binding(get: { prefs.posts }, set: { on in
                    Task { working = true; var next = prefs; next.posts = on; _ = await account.setEmailPrefs(next); working = false }
                })).disabled(working)
                Toggle("Account Notices", isOn: Binding(get: { prefs.account }, set: { on in
                    Task { working = true; var next = prefs; next.account = on; _ = await account.setEmailPrefs(next); working = false }
                })).disabled(working)
                Button("Remove Email", role: .destructive) {
                    Task { working = true; _ = await account.removeEmail(); working = false }
                }.disabled(working)
            } else {
                TextField("Email (Optional)", text: $email)
                #if os(iOS)
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).textContentType(.emailAddress)
                #endif
                    .autocorrectionDisabled().submitLabel(.send).onSubmit(sendLink)
                Button("Send Confirmation Link", action: sendLink)
                    .disabled(working || !email.contains("@"))
                if let pending = account.pendingEmail {
                    Text("Check \(pending) for a confirmation link. It works for 24 hours.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        } header: { Text("Email") } footer: {
            Text("Used only for the emails you choose. Never shown to anyone, shared or used for marketing.")
        }
    }
    private func sendLink() {
        guard email.contains("@") else { return }
        Task { working = true; if await account.requestEmail(email) { email = "" }; working = false }
    }
    private func saveName() {
        Task { working = true; _ = await account.rename(to: name); working = false }
    }
}

/// The public page: on or off, its address, and each section it shows. Everything is off until
/// turned on; new check-ins wait a day unless that's turned off.
struct PublicPageSettingsView: View {
    @EnvironmentObject private var account: AccountSession
    @Environment(\.openURL) private var openURL
    @State private var working = false
    @State private var copied = false
    private let rows: [(key: String, label: String, hint: String, path: KeyPath<AccountProfile.PageSettings, Bool>)] = [
        ("checkIns", "Check-Ins", "Place, day and time of each visit.", \.checkIns),
        ("awards", "Awards", "The awards you have earned and when.", \.awards),
        ("posts", "Reviews and Photos", "Your posts are already public on each place.", \.posts),
        ("baseCamp", "Base Camp", "Shows the Rivian place you picked as your Base Camp.", \.baseCamp),
    ]

    var body: some View {
        Form {
            if let profile = account.profile {
                Section {
                    Toggle("Public Page", isOn: Binding(get: { profile.isPublic },
                                                        set: { on in Task { working = true; _ = await account.setPublic(on); working = false } }))
                        .disabled(working)
                    if profile.isPublic, let url = profile.pageURL {
                        Text(url.absoluteString.replacingOccurrences(of: "https://", with: ""))
                            .font(.callout.weight(.semibold)).foregroundStyle(.tint).textSelection(.enabled)
                        Button(copied ? "Link Copied" : "Copy Link") {
                            #if os(iOS)
                            UIPasteboard.general.url = url
                            #endif
                            copied = true
                            Task { try? await Task.sleep(for: .seconds(2)); copied = false }
                        }
                        ShareLink("Share Page", item: url)
                    }
                } footer: {
                    Text(profile.isPublic
                         ? "Anyone with the link can see your page. It shows your name, picture and only the sections you turn on below. If you change your name, the link changes with it and old links still work."
                         : "Off. Turn it on for a page you can share. Your notes and trips stay private.")
                }
                if profile.isPublic {
                    Section("Show on Your Page") {
                        ForEach(rows, id: \.key) { row in
                            Toggle(isOn: binding(row.key, row.path)) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(row.label)
                                    Text(row.hint).font(.footnote).foregroundStyle(.secondary)
                                }
                            }.disabled(working)
                        }
                    }
                    if profile.pageSettings.checkIns {
                        Section {
                            Toggle(isOn: binding("waitADay", \.waitADay)) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Wait a Day")
                                    Text("New check-ins appear the next day, not while you are there.").font(.footnote).foregroundStyle(.secondary)
                                }
                            }.disabled(working)
                        } header: { Text("Check-In Privacy") } footer: {
                            Text(account.syncOn
                                 ? "To hide one visit, open it in your journal and turn off Show on Public Page. Notes are never shared."
                                 : "Check-ins come from your synced journal. With Sync My Journal off, your page shows the visits last synced and new ones don’t appear. Notes are never shared.")
                        }
                    }
                    if let url = profile.pageURL {
                        Section { Button("Preview Public Page") { openURL(url) } }
                    }
                }
                if let problem = account.problem { Section { Text(problem).foregroundStyle(.orange) } }
            }
        }
        .navigationTitle("Public Page")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    private func binding(_ key: String, _ path: KeyPath<AccountProfile.PageSettings, Bool>) -> Binding<Bool> {
        Binding(get: { account.profile?.pageSettings[keyPath: path] ?? false },
                set: { on in Task { working = true; _ = await account.setPage(key, on); working = false } })
    }
}
