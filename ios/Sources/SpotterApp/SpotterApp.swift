import SwiftUI
import MapKit
import UniformTypeIdentifiers
#if os(iOS)
import WidgetKit
#endif
#if SWIFT_PACKAGE
import SpotterCore
#endif


// The same composition runs on iPhone and in the phone-sized desktop preview.
struct GuidePalette {
    let scheme: ColorScheme
    var paper: Color { scheme == .dark ? Color(white: 0.115) : Color(red: 0.95, green: 0.95, blue: 0.97) }
    var surface: Color { scheme == .dark ? Color(white: 0.18) : .white }
    var ink: Color { scheme == .dark ? Color(white: 0.95) : Color(white: 0.10) }
    var secondary: Color { scheme == .dark ? Color(white: 0.65) : Color(white: 0.43) }
    var line: Color { ink.opacity(0.10) }
    /// Text on an accent fill: the dark-mode accent is light, so it takes dark text, as on the website.
    var onAccent: Color { scheme == .dark ? Color(hex: "#17231b") : .white }
    var accent: Color { scheme == .dark ? .guide(0.80, 0.07, 150) : .guide(0.38, 0.055, 155) }
    static let charcoal = Color(white: 0.10)
    static let forest = Color(hex: "#244e3c")
    static let cream = Color(white: 0.96)
    static let yellow = Color(hex: "#d8e7db")

}

extension Color {
    /// Facades marks visits in orange; it is used only for the person's own visits.
    static let visited = Color(red: 0.96, green: 0.62, blue: 0.04)
    // OKLCH design tokens converted to sRGB for SwiftUI.
    static func guide(_ l: Double, _ c: Double, _ h: Double) -> Color {
        let a = c * cos(h * .pi / 180), b = c * sin(h * .pi / 180)
        let ll = pow(l + 0.3963377774 * a + 0.2158037573 * b, 3)
        let mm = pow(l - 0.1055613458 * a - 0.0638541728 * b, 3)
        let ss = pow(l - 0.0894841775 * a - 1.291485548 * b, 3)
        func gamma(_ x: Double) -> Double {
            min(1, max(0, x <= 0.0031308 ? 12.92 * x : 1.055 * pow(x, 1 / 2.4) - 0.055))
        }
        return Color(.sRGB, red: gamma(4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss),
                     green: gamma(-1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss),
                     blue: gamma(-0.0041960863 * ll - 0.7034186147 * mm + 1.707614701 * ss), opacity: 1)
    }
}

extension Place {
    /// The small line above a card's name, where Facades shows the store number.
    var cardCaption: String {
        let types = shortTypeLabel
        guard statusGroup == .comingSoon else { return types }
        return permit.map { "\(types) · \(($0.label ?? $0.stageLabel).titleCased)" } ?? "\(types) · Coming Soon"
    }
    var cardLocality: String { [city, region].filter { !$0.isEmpty }.joined(separator: ", ") }
    /// The detail line under a card's name. Many charging sites are named for their city, so
    /// those show the street address instead of repeating the name.
    var cardSubtitle: String {
        guard guideName.localizedCaseInsensitiveContains(city), let address, !address.isEmpty else { return cardLocality }
        return address
    }
    var postalAddress: String {
        let country = country == "US" ? "United States" : country == "CA" ? "Canada" : country
        return [address, "\(city), \(region)\(postalCode.map { " " + $0 } ?? "")", country]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
    }
    var guideTitle: String {
        let prefix = "\(city), \(region)"
        guard !city.isEmpty, guideName.hasPrefix(prefix) else { return guideName }
        let suffix = guideName.dropFirst(prefix.count).trimmingCharacters(in: CharacterSet(charactersIn: " -"))
        return suffix.isEmpty ? city : suffix
    }
    var directionsURL: URL? {
        guard status != "planned", listed else { return nil }
        var parts = URLComponents(string: "https://maps.apple.com/")!
        if hasPreciseCoordinates {
            parts.queryItems = [URLQueryItem(name: "daddr", value: "\(latitude!),\(longitude!)")]
        } else if let address {
            parts.queryItems = [URLQueryItem(name: "daddr", value: "\(address), \(locality)")]
        } else { return nil }
        return parts.url
    }
}

enum AppAppearance: String, CaseIterable, Identifiable {
    case light = "Light", dark = "Dark", system = "System"
    var id: String { rawValue }
    var colorScheme: ColorScheme? {
        switch self { case .system: nil; case .light: .light; case .dark: .dark }
    }
    #if os(iOS)
    /// Applies to every window, including presented sheets, and takes effect immediately.
    @MainActor func applyToWindows() {
        let style: UIUserInterfaceStyle = switch self { case .system: .unspecified; case .light: .light; case .dark: .dark }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { window.overrideUserInterfaceStyle = style }
        }
    }
    #endif
}

@main
struct RivianSpotterApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var showsLaunchSplash = true
    #endif
    @StateObject private var store = SpotterStore()
    @AppStorage("appearance") private var appearance = AppAppearance.system.rawValue
    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(store).environmentObject(store.location).environmentObject(store.sync)
                .environmentObject(store.account)
            #if os(macOS)
                .preferredColorScheme((AppAppearance(rawValue: appearance) ?? .system).colorScheme)
                .frame(width: 440, height: 820)
            #else
                .overlay {
                    if showsLaunchSplash {
                        LaunchSplash(isVisible: $showsLaunchSplash)
                            .transition(.opacity)
                    }
                }
                // Set on the window, not with preferredColorScheme: SwiftUI doesn't release a forced
                // Light or Dark on an open sheet when the choice returns to System.
                .onChange(of: appearance, initial: true) { _, value in AppAppearance(rawValue: value)?.applyToWindows() }
            #endif
        }
        #if os(macOS)
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
        #endif
    }
}

#if os(iOS)
private struct LaunchSplash: View {
    @Binding var isVisible: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            // Match the system launch storyboard so the handoff is visually continuous.
            Color(uiColor: .systemGroupedBackground)
            Image("BrandMark").resizable().scaledToFit().frame(width: 60, height: 60)
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
        .allowsHitTesting(false)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            do { try await Task.sleep(for: .milliseconds(650)) }
            catch { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                isVisible = false
            }
        }
    }
}
#endif

private struct SidebarVisibleKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// True in the wide layout, whose sidebar already offers Settings and the category list.
    var sidebarVisible: Bool {
        get { self[SidebarVisibleKey.self] }
        set { self[SidebarVisibleKey.self] = newValue }
    }
}

struct PrimaryAction: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.guideFont(17, .semibold)
            .foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 48)
            .background(GuidePalette.forest, in: RoundedRectangle(cornerRadius: 12))
            .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.4)
    }
}

extension PlaceType {
    var browseTitle: String {
        switch self {
        case .ran: "Rivian Adventure Network"
        case .waypoint: "Waypoints"
        case .space: "Spaces"
        case .demo: "Demo Centers"
        case .service: "Service Centers"
        case .outpost: "Outposts"
        }
    }
    var browseSubtitle: String {
        switch self {
        case .ran: "DC Fast Charging"
        case .waypoint: "Level 2 Charging"
        case .space: "Meet Rivian"
        case .demo: "Get Behind the Wheel"
        case .service: "Care for Your Vehicle"
        case .outpost: "Recharge and Explore"
        }
    }
    func browseColor(in scheme: ColorScheme) -> Color {
        switch self {
        case .ran, .waypoint: return Color(hex: mapColorHex)
        case .space: return scheme == .dark ? .guide(0.80, 0.07, 150) : .guide(0.38, 0.055, 155)
        case .demo: return scheme == .dark ? .guide(0.79, 0.07, 240) : .guide(0.42, 0.06, 240)
        case .service: return scheme == .dark ? .guide(0.79, 0.06, 55) : .guide(0.43, 0.04, 55)
        case .outpost: return scheme == .dark ? .guide(0.82, 0.08, 105) : .guide(0.39, 0.08, 105)
        }
    }
}


struct DetailFact: View {
    let title: String
    let value: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).secondary)
            Text(value).guideFont(14).lineSpacing(3)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ExportJournalButton: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @State private var showExport = false
    @State private var document = JournalDocument(data: Data())
    var body: some View {
        Button {
            if let data = store.export() { document = JournalDocument(data: data); showExport = true }
        } label: { Text("Export My Journal") }
            .foregroundStyle(GuidePalette(scheme: scheme).accent)
            .frame(minHeight: 44).disabled(!store.ready)
            .fileExporter(isPresented: $showExport, document: document, contentType: .json,
                          defaultFilename: "RivSpotter-Journal") { result in
                if case .failure(let error) = result { store.error = error.localizedDescription }
            }
    }
}

struct VisitRow: View {
    let visit: Visit
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            VStack(spacing: 3) {
                Text(visit.visitedAt, format: .dateTime.month(.abbreviated)).textCase(.uppercase)
                    .guideFont(10, .bold).tracking(1)
                Text(visit.visitedAt, format: .dateTime.day()).guideFont(26, .medium)
                Text(visit.visitedAt, format: .dateTime.year()).guideFont(10)
            }.foregroundStyle(GuidePalette(scheme: scheme).secondary).frame(minWidth: 40)
            VStack(alignment: .leading, spacing: 7) {
                Text(visit.place.guideTitle).guideFont(17, .semibold)
                Text("\(visit.type.rawValue) · \(visit.place.city), \(visit.place.region)")
                    .guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).accent)
                if !visit.note.isEmpty {
                    Text(visit.note).guideFont(15).foregroundStyle(GuidePalette(scheme: scheme).secondary).lineLimit(3).lineSpacing(3)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption2).foregroundStyle(GuidePalette(scheme: scheme).secondary)
        }.padding(.vertical, 20).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

struct SheetHeader: View {
    let title: String
    let close: () -> Void
    var body: some View {
        HStack {
            Text(title).guideFont(17, .semibold)
            Spacer()
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 14, weight: .semibold)).frame(width: 44, height: 44)
            }.buttonStyle(.plain).accessibilityLabel("Close")
        }
    }
}

private struct VisitFields: View {
    let place: Place
    @Binding var date: Date
    @Binding var note: String
    @Binding var type: PlaceType
    var allowTypeChange = true
    @Environment(\.colorScheme) private var scheme
    @FocusState private var noteFocused: Bool
    private var palette: GuidePalette { .init(scheme: scheme) }
    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 8) {
                Label(place.typeLabel, systemImage: place.types.first?.symbol ?? "mappin").guideFont(15).foregroundStyle(palette.accent)
                Text(place.guideTitle).guideFont(28, .bold).tracking(-0.5)
                Text(place.locality).guideFont(15).foregroundStyle(palette.secondary)
            }
            if place.status == "planned" || !place.listed {
                Text("Listed as \(place.statusLabel.lowercased()). Record a visit you actually made; this won’t change its published status.")
                    .guideFont(13).foregroundStyle(palette.secondary)
            }
            VStack(spacing: 18) {
                DatePicker("Visit Date", selection: $date, in: ...Date(), displayedComponents: .date)
                if place.types.count > 1 && allowTypeChange {
                    Picker("Visited As", selection: $type) {
                        ForEach(place.types) { Text($0.rawValue).tag($0) }
                    }
                }
            }.guideFont(15).frame(maxWidth: .infinity).padding(18).background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Notes").guideFont(15, .semibold)
                    Spacer()
                    // Return adds a line in a multi-line note, so give the keyboard an explicit exit.
                    if noteFocused {
                        Button("Done") { noteFocused = false }.guideFont(15, .semibold).buttonStyle(.plain)
                            .foregroundStyle(palette.accent).frame(minHeight: 44)
                    } else {
                        Text("Optional").guideFont(13).foregroundStyle(palette.secondary)
                    }
                }.frame(minHeight: 44)
                TextField("Add a Private Note", text: $note, axis: .vertical).textFieldStyle(.plain).focused($noteFocused)
                    .guideFont(17).lineLimit(5...8).padding(18)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(palette.line, lineWidth: 1))
                if note.count > 3500 {
                    Text("\(note.count) / 4,000").guideFont(13).foregroundStyle(note.count > 4000 ? .red : palette.secondary)
                }
            }
        }
    }
}

struct CheckInView: View {
    let place: Place
    var onSaved: ((Visit) -> Void)?
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var date = Date()
    @State private var note = ""
    @State private var type: PlaceType
    @State private var saved = false
    @State private var actionError: String?
    init(place: Place, onSaved: ((Visit) -> Void)? = nil) { self.place = place; self.onSaved = onSaved; _type = State(initialValue: place.types.first ?? .space) }
    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: saved ? "Visit Saved" : "Check In", close: { dismiss() }).padding(.horizontal, 24).padding(.top, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if saved {
                        VStack(spacing: 22) {
                            Image(systemName: "checkmark.seal").font(.system(size: 64, weight: .ultraLight))
                                .foregroundStyle(GuidePalette(scheme: scheme).accent).padding(.top, 48)
                            Text("Visit Saved").guideFont(34, .bold).tracking(-1)
                            Text(place.guideTitle).guideFont(17, .semibold).multilineTextAlignment(.center)
                            Text(date, format: .dateTime.month(.wide).day().year()).guideFont(15)
                            Text("Added to Visited.").guideFont(15).foregroundStyle(GuidePalette(scheme: scheme).secondary)
                            Button("Done") { dismiss() }.buttonStyle(PrimaryAction()).padding(.top, 24)
                        }.frame(maxWidth: .infinity)
                    } else {
                        VisitFields(place: place, date: $date, note: $note, type: $type)
                        Button {
                            var visit: Visit?
                            saved = store.perform { visit = try $0.checkIn(at: place, type: type, date: date, note: note) }
                            if let visit { onSaved?(visit) }
                            if !saved { actionError = store.takeError() }
                        } label: { Label("Save Visit", systemImage: "checkmark") }
                            .buttonStyle(PrimaryAction()).disabled(note.count > 4000 || !store.ready)
                        Label("Visits and notes are private.", systemImage: "lock")
                            .guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).secondary)
                    }
                }.padding(24)
            }.scrollDismissesKeyboard(.interactively)
        }.background(GuidePalette(scheme: scheme).paper).foregroundStyle(GuidePalette(scheme: scheme).ink)
            .tint(GuidePalette(scheme: scheme).accent).actionError($actionError)
        #if os(macOS)
            .frame(width: 420, height: 640)
        #endif
    }
}

struct VisitEditor: View {
    let visit: Visit
    @EnvironmentObject private var store: SpotterStore
    @EnvironmentObject private var account: AccountSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var date: Date
    @State private var note: String
    @State private var type: PlaceType
    @State private var confirmDelete = false
    @State private var actionError: String?
    @State private var shownOnPage: Bool
    init(visit: Visit) {
        self.visit = visit
        _date = State(initialValue: visit.visitedAt); _note = State(initialValue: visit.note); _type = State(initialValue: visit.type)
        _shownOnPage = State(initialValue: visit.hideFromPage != true)
    }
    /// The switch appears while check-ins are on the public page.
    private var pageShowsCheckIns: Bool { account.profile.map { $0.isPublic && $0.pageSettings.checkIns } ?? false }
    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Your Visit", close: { dismiss() }).padding(.horizontal, 24).padding(.top, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VisitFields(place: visit.place, date: $date, note: $note, type: $type, allowTypeChange: false)
                    // The page reads the synced journal, so the switch only works while sync is on.
                    if (pageShowsCheckIns || visit.hideFromPage == true) && account.syncOn {
                        VStack(alignment: .leading, spacing: 6) {
                            Toggle("Show on Public Page", isOn: $shownOnPage).guideFont(16, .semibold)
                            Text("Shows the place, day and time on your public page. Your note is never shared.")
                                .guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).secondary)
                        }
                    } else if pageShowsCheckIns {
                        Text("Your public page shows check-ins from your synced journal. Turn on Sync My Journal in Account to choose which visits it shows.")
                            .guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).secondary)
                    }
                    Button("Save Changes") {
                        let shown: Bool? = shownOnPage == (visit.hideFromPage != true) ? nil : shownOnPage
                        if store.perform({ try $0.update(visit, date: date, note: note, shownOnPage: shown) }) { dismiss() }
                        else { actionError = store.takeError() }
                    }.buttonStyle(PrimaryAction()).disabled(note.count > 4000)
                    ShareLink(item: receipt) { Label("Share This Visit", systemImage: "square.and.arrow.up").guideFont(15, .semibold) }
                        .buttonStyle(.plain).foregroundStyle(GuidePalette(scheme: scheme).accent)
                    Text("Shares the place and date. Your note stays private.").guideFont(13).foregroundStyle(GuidePalette(scheme: scheme).secondary)
                    // The sheet's ink foreground would otherwise override the destructive role's red.
                    Button("Delete Visit", role: .destructive) { confirmDelete = true }
                        .buttonStyle(.plain).guideFont(15, .semibold).foregroundStyle(.red).padding(.vertical, 12)
                }.padding(24)
            }.scrollDismissesKeyboard(.interactively)
        }.background(GuidePalette(scheme: scheme).paper).foregroundStyle(GuidePalette(scheme: scheme).ink)
            .tint(GuidePalette(scheme: scheme).accent)
            .confirmationDialog("Delete this visit?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete Visit", role: .destructive) {
                    if store.perform({ try $0.delete(visit) }) { dismiss() }
                    else { actionError = store.takeError() }
                }
            } message: { Text("This removes the visit and its note from your journal.") }
            .actionError($actionError)
        #if os(macOS)
            .frame(width: 420, height: 680)
        #endif
    }
    private var receipt: String {
        "I visited \(visit.place.name) · \(visit.type.rawValue)\n\(visit.visitedAt.formatted(date: .long, time: .omitted))\n\(visit.place.websiteURL?.absoluteString ?? "https://rivspotter.com")"
    }
}

struct JournalDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    var data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

extension View {
    /// Hands the app's shared objects to a sheet explicitly. On iPhone and iPad sheets inherit
    /// them, but the iPad app running on a Mac presents some sheets without them, and reading a
    /// missing environment object crashes.
    func spotterEnvironment(_ store: SpotterStore) -> some View {
        environmentObject(store).environmentObject(store.location).environmentObject(store.sync).environmentObject(store.account)
    }
    func actionError(_ message: Binding<String?>) -> some View {
        alert("Couldn’t Save Your Change", isPresented: Binding(
            get: { message.wrappedValue != nil },
            set: { if !$0 { message.wrappedValue = nil } })) {
                Button("OK") { message.wrappedValue = nil }
            } message: { Text(message.wrappedValue ?? "") }
    }
}

private struct GuideFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight
    init(_ size: CGFloat, _ weight: Font.Weight) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
        self.weight = weight
    }
    func body(content: Content) -> some View { content.font(.system(size: size, weight: weight)) }
}
extension View {
    func guideFont(_ size: CGFloat, _ weight: Font.Weight = .regular) -> some View {
        modifier(GuideFont(size, weight))
    }
    /// Fixed-size controls like the tab bar show an enlarged copy on long press at accessibility sizes.
    @ViewBuilder func largeContentViewerIfAvailable() -> some View {
        #if os(iOS)
        accessibilityShowsLargeContentViewer()
        #else
        self
        #endif
    }
    /// Screens use custom navigation, so restore the system's swipe from the leading edge to go back.
    func edgeSwipeBack(_ back: (() -> Void)?) -> some View {
        simultaneousGesture(DragGesture(minimumDistance: 20, coordinateSpace: .local).onEnded { value in
            guard let back, value.startLocation.x < 28, value.translation.width > 80,
                  abs(value.translation.height) < value.translation.width / 2 else { return }
            back()
        })
    }
}
