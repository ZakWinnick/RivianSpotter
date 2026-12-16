import SwiftUI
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
                        Image(systemName: "person.crop.circle.fill").font(.system(size: 36)).foregroundStyle(palette.accent)
                            .accessibilityHidden(true)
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
    @State private var name = ""
    @State private var confirmDelete = false
    @State private var working = false
    var body: some View {
        NavigationStack {
            Form {
                if let profile = account.profile {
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
                        Toggle("Public Profile", isOn: Binding(get: { profile.isPublic },
                                                                set: { on in Task { working = true; _ = await account.setPublic(on); working = false } }))
                            .disabled(working)
                    } footer: {
                        Text("Shows your name and awards to people who open your profile from a photo or review. Your journal, visits and trips stay private.")
                    }
                    if profile.isModerator {
                        Section {
                            NavigationLink { ModerationQueueView() } label: { Label("Moderation Queue", systemImage: "flag") }
                        } footer: { Text("Reported reviews and photos. Three reports hide a post until a moderator keeps or removes it.") }
                    }
                    if let problem = account.problem { Section { Text(problem).foregroundStyle(.orange) } }
                    Section {
                        Button("Sign Out") { Task { working = true; await account.signOut(); working = false; dismiss() } }
                            .disabled(working)
                    } footer: { Text("Signing out keeps your journal on this device and in iCloud.") }
                    Section {
                        Button("Delete Account", role: .destructive) { confirmDelete = true }.disabled(working)
                    } footer: {
                        Text("Your account and its synced journal are hidden at once and permanently deleted after 30 days. Sign in again within 30 days to restore it. Your journal on this device and in iCloud isn’t deleted.")
                    }
                }
            }
            .navigationTitle("Account").inlineNavigationTitle()
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .onAppear { name = account.profile?.displayName ?? "" }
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
    private func saveName() {
        Task { working = true; _ = await account.rename(to: name); working = false }
    }
}
