import SwiftUI
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// Each collection the iPad sidebar and the iPhone Browse tab can open, following Facades.
enum Destination: Hashable {
    case trips, all, lists, visited, saved, receipts, regions, data, map, glossary
    /// Base Camp is a sidebar destination; Settings is a sheet action.
    case baseCamp, settings
    case region(String), type(PlaceType), feature(String), status(PlaceStatusGroup)
    /// The places of one type you've visited, from Lists → Visited by Type.
    case visitedType(PlaceType)

    var isVisited: Bool {
        if case .visitedType = self { return true }
        return self == .visited
    }
}

enum Route: Hashable {
    case place(String)
    case trip(UUID)
    case destination(Destination)
}

private struct NavigateKey: EnvironmentKey { static let defaultValue: (Route) -> Void = { _ in } }
extension EnvironmentValues {
    /// Pushes onto the current navigation stack, for places opened outside a NavigationLink
    /// (map pins, sheets).
    var navigate: (Route) -> Void {
        get { self[NavigateKey.self] }
        set { self[NavigateKey.self] = newValue }
    }
}

extension View {
    func routeDestinations() -> some View {
        navigationDestination(for: Route.self) { route in
            switch route {
            case .place(let id): PlaceDetail(placeID: id)
            case .trip(let id): TripDetailView(tripID: id)
            case .destination(let destination): DestinationView(destination: destination)
            }
        }
    }
}

// MARK: - Root

struct RootView: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection: Destination? = .map
    #if DEBUG
    /// A screenshot screen to push once the sidebar has applied its new selection, which clears the path.
    @State private var pendingScreenshotRoute: Route?
    #endif
    @State private var widePath = NavigationPath()
    @State private var tab = Tab.map
    @State private var paths: [Tab: NavigationPath] = [:]
    @State private var showSettings = false
    @State private var showBaseCampPicker = false
    @State private var highlightedSidebarAction: Destination?
    @State private var mapRequest = 0
    @State private var nearMeRequest = false
    enum Tab: Hashable { case trips, locations, map, lists, browse }
    private var palette: GuidePalette { .init(scheme: scheme) }
    var body: some View {
        GeometryReader { geometry in
            Group {
                if geometry.size.width >= 700 { wide } else { compact }
            }.environment(\.sidebarVisible, geometry.size.width >= 700)
        }
        .background(palette.paper).tint(palette.accent)
        .sheet(isPresented: $showSettings, onDismiss: {
            if highlightedSidebarAction == .settings { highlightedSidebarAction = nil }
        }) { SettingsView().spotterEnvironment(store) }
        .sheet(isPresented: $showBaseCampPicker, onDismiss: {
            if highlightedSidebarAction == .baseCamp { highlightedSidebarAction = nil }
        }) { BaseCampPicker().spotterEnvironment(store) }
        .task { await store.refreshCatalog() }
        .onOpenURL(perform: openLink)
        #if DEBUG
        .onAppear(perform: openScreenshotRoute)
        #endif
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                store.refresh(); store.location.refreshAuthorization(); store.sync.refreshAccount()
                Task { await store.refreshCatalog() }
            }
        }
        .alert("Couldn’t complete that", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("OK") { store.error = nil }
        } message: { Text(store.error ?? "") }
    }

    #if DEBUG
    /// App Store screenshots: `-ScreenshotTab trips|locations|lists|map|browse` selects a tab or
    /// sidebar item, `-ScreenshotOpen place:<id>|trip|type:<PlaceType>|data|receipts|regions|glossary` pushes a
    /// screen, and `-ScreenshotSample YES` fills an empty journal with sample visits, saves, a Base
    /// Camp and a trip. See `ios/Tools/capture-screenshots.sh`. Debug builds only.
    private func openScreenshotRoute() {
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: "ScreenshotSample") { seedScreenshotJournal() }
        let initialSelection = selection
        switch defaults.string(forKey: "ScreenshotTab") {
        case "trips": tab = .trips; selection = .trips
        case "locations": tab = .locations; selection = .all
        case "lists": tab = .lists; selection = .lists
        case "map": tab = .map; selection = .map
        case "browse": tab = .browse
        default: break
        }
        guard let open = defaults.string(forKey: "ScreenshotOpen") else { return }
        let route: Route
        switch open {
        case "data": route = .destination(.data)
        case "receipts": route = .destination(.receipts)
        case "regions": route = .destination(.regions)
        case "glossary": route = .destination(.glossary)
        case "trip":
            guard let trip = store.trips.first else { return }
            route = .trip(trip.id)
        case let value where value.hasPrefix("type:"):
            guard let type = PlaceType(rawValue: String(value.dropFirst("type:".count))) else { return }
            route = .destination(.type(type))
        default: route = .place(String(open.dropFirst("place:".count)))
        }
        // A new sidebar selection resets the wide path after this runs, so push there afterwards.
        if selection != initialSelection { pendingScreenshotRoute = route } else { widePath.append(route) }
        paths[tab, default: NavigationPath()].append(route)
    }

    /// A believable California journal for screenshots. Runs only on an empty journal with no trips.
    private func seedScreenshotJournal() {
        guard store.journal.visits.isEmpty, store.journal.savedPlaces.isEmpty, store.trips.isEmpty else { return }
        let now = Date(), day: TimeInterval = 86_400
        let cortemadera = "136055300967291", sanFrancisco = "18", asilomar = "175138114099633",
            pismo = "180247158082072", ventura = "242062678117749", laguna = "13"
        let visits: [(String, PlaceType, Double, String)] = [
            (cortemadera, .ran, 1, "Quick top-up before heading south."),
            (sanFrancisco, .space, 2, "Coffee and a look at the R2."),
            (asilomar, .waypoint, 3, "Sunset at the beach while it charged."),
            ("79", .space, 9, ""),
            ("12", .outpost, 21, "Stars were unreal."),
            ("89", .service, 34, ""),
            (pismo, .ran, 47, ""),
        ]
        var logged: [String: UUID] = [:]
        for (id, type, daysAgo, note) in visits {
            guard let place = store.place(id: id) else { continue }
            store.perform { journal in
                logged[id] = try journal.checkIn(at: place, type: type, date: now - daysAgo * day, note: note).id
            }
        }
        for id in ["90", "7", "193319961661884"] {
            if let place = store.place(id: id) { store.perform { try $0.toggleSaved(place) } }
        }
        if let home = store.place(id: cortemadera) { store.perform { try $0.setBaseCamp(home) } }
        store.performTrip { trips in
            let trip = try trips.create(name: "Highway 1 weekend")
            for id in [cortemadera, sanFrancisco, asilomar, pismo, ventura, laguna] {
                guard let place = store.place(id: id) else { continue }
                try trips.add(place: place, to: trip)
                if let visit = logged[id], id != pismo { try trips.attach(visit: visit, to: place.id, in: trip) }
            }
        }
    }
    #endif

    /// Widget links: `rivspotter://place/<id>` opens a place; `nearby` and `location` show the
    /// Map with Near Me on, which asks for location access when it hasn't been decided.
    /// Universal links: `https://app.rivspotter.com/locations/<slug>/` (or the old rivspotter.com address) opens that place.
    private func openLink(_ url: URL) {
        if ["https", "http"].contains(url.scheme ?? ""), ["rivspotter.com", "www.rivspotter.com", "app.rivspotter.com"].contains(url.host ?? "") {
            let parts = url.pathComponents.filter { $0 != "/" }
            guard parts.count >= 2, parts[0] == "locations",
                  let place = store.places.first(where: { $0.slug == parts[1] }) else { return }
            openPlace(place.id)
            return
        }
        guard ["rivspotter", "rivianspotter"].contains(url.scheme ?? "") else { return }
        switch url.host {
        case "place":
            guard let id = url.pathComponents.dropFirst().first, !id.isEmpty else { return }
            openPlace(id)
        case "nearby", "location":
            showSettings = false; showBaseCampPicker = false; highlightedSidebarAction = nil
            tab = .map; selection = .map
            widePath = NavigationPath(); paths[.map] = NavigationPath()
            mapRequest += 1; nearMeRequest = true
        default: break
        }
    }

    private func openPlace(_ id: String) {
        showSettings = false; showBaseCampPicker = false; highlightedSidebarAction = nil
        widePath.append(Route.place(id))
        paths[tab, default: NavigationPath()].append(Route.place(id))
    }

    private var wide: some View {
        NavigationSplitView {
            List(selection: Binding(get: { highlightedSidebarAction ?? selection }, set: { destination in
                // Buttons in a selectable sidebar can produce a transient nil selection.
                // Keep the current destination while presenting an action sheet.
                guard let destination else { return }
                if destination == .settings {
                    highlightedSidebarAction = .settings
                    showSettings = true
                    return
                }
                if destination == .baseCamp && store.baseCamp == nil {
                    highlightedSidebarAction = .baseCamp
                    showBaseCampPicker = true
                    return
                }
                highlightedSidebarAction = nil
                selection = destination
            })) {
                DirectoryRows(wide: true, settings: {
                    highlightedSidebarAction = .settings; showSettings = true
                }, baseCamp: {
                    highlightedSidebarAction = .baseCamp; openBaseCamp(wide: true)
                })
            }.listStyle(.sidebar)
                .navigationTitle("RivSpotter").inlineNavigationTitle()
                .brandHeader(showsName: true)
                // Keep the detail pane usable when a split view is restored after resizing.
                // SwiftUI may adjust these preferred widths for the current environment.
                .navigationSplitViewColumnWidth(min: 230, ideal: 230, max: 260)
        } detail: {
            NavigationStack(path: $widePath) {
                DestinationView(destination: selection ?? .all, mapRequest: mapRequest, nearMeRequest: $nearMeRequest).routeDestinations()
            }.environment(\.navigate) { widePath.append($0) }
        }
        .onChange(of: selection) { _, value in
            widePath = NavigationPath()
            if value == .map { mapRequest += 1 }
            #if DEBUG
            if let route = pendingScreenshotRoute { widePath.append(route); pendingScreenshotRoute = nil }
            #endif
        }
    }

    private var compact: some View {
        TabView(selection: Binding(get: { tab }, set: { next in
            // Choosing the current tab again returns to its first screen, as in system apps.
            if next == tab { paths[next] = NavigationPath(); if next == .map { mapRequest += 1 } }
            tab = next
        })) {
            stack(.trips) { DestinationView(destination: .trips) }
                .tabItem { Label("Trips", systemImage: "point.topleft.down.to.point.bottomright.curvepath") }.tag(Tab.trips)
            stack(.locations) { DestinationView(destination: .all) }
                .tabItem { Label("Locations", systemImage: "square.grid.2x2") }.tag(Tab.locations)
            stack(.map) { DestinationView(destination: .map, mapRequest: mapRequest, nearMeRequest: $nearMeRequest) }
                .tabItem { Label("Map", systemImage: "map") }.tag(Tab.map)
            stack(.lists) { DestinationView(destination: .lists) }
                .tabItem { Label("Lists", systemImage: "list.bullet.rectangle.portrait") }.tag(Tab.lists)
            stack(.browse) {
                List { DirectoryRows(wide: false, settings: { showSettings = true }, baseCamp: { openBaseCamp(wide: false) }) }
                    .fixedListTitle("Browse", background: palette.paper)
            }.tabItem { Label("Browse", systemImage: "square.stack") }.tag(Tab.browse)
        }
    }

    private func stack<Content: View>(_ tab: Tab, @ViewBuilder _ content: () -> Content) -> some View {
        let path = Binding(get: { paths[tab] ?? NavigationPath() }, set: { paths[tab] = $0 })
        return NavigationStack(path: path) { content().brandHeader(showsName: false).routeDestinations() }
            .environment(\.navigate) { route in paths[tab, default: NavigationPath()].append(route) }
    }

    private func openBaseCamp(wide: Bool) {
        guard let place = store.baseCamp else { showBaseCampPicker = true; return }
        if wide { selection = .baseCamp; highlightedSidebarAction = nil }
        else { paths[.browse, default: NavigationPath()].append(Route.place(place.id)) }
    }
}

/// Facades' sidebar: collections, Browse, Location Type, Site Feature, Status, then Base Camp,
/// Glossary, and Settings. The iPhone Browse tab shows the same rows.
private struct DirectoryRows: View {
    let wide: Bool
    let settings: () -> Void
    let baseCamp: () -> Void
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let places = store.places
        if wide {
            Section("\(places.count) Locations") {
                row(.trips, "Trips", "point.topleft.down.to.point.bottomright.curvepath")
                row(.all, "All Locations", "square.grid.2x2")
                row(.lists, "Lists", "list.bullet.rectangle.portrait")
                row(.visited, "Visited", "checkmark.seal", count: store.visitedPlaces.count)
                row(.saved, "Saved", "bookmark", count: store.journal.savedPlaces.count)
            }
        }
        Section("Browse") {
            row(.regions, "States & Provinces", "flag")
            row(.data, "Location Data", "chart.bar")
            if wide { row(.map, "Map", "map") }
            row(.glossary, "Glossary", "book")
        }
        Section("Location Type") {
            ForEach(PlaceType.allCases) { type in
                row(.type(type), type.browseTitle, type.symbol, color: type.browseColor(in: scheme),
                    count: places.filter { $0.browseTypes.contains(type) }.count)
            }
        }
        Section("Status") {
            // Current listings are the whole directory, so only the exceptions get a row.
            ForEach(PlaceStatusGroup.allCases.filter { $0 != .listed }) { status in
                let count = places.filter { $0.statusGroup == status }.count
                if count > 0 { row(.status(status), status.rawValue, status.symbol, count: count) }
            }
        }
        Section {
            if wide {
                NavigationLink(value: Destination.baseCamp) { baseCampLabel }
                NavigationLink(value: Destination.settings) { Label("Settings", systemImage: "gearshape") }
            } else {
                Button(action: baseCamp) { baseCampLabel }.foregroundStyle(.primary)
                Button(action: settings) { Label("Settings", systemImage: "gearshape") }.foregroundStyle(.primary)
            }
        } footer: {
            if !wide, let notice = store.catalogBanner { Text(notice) }
        }
    }
    private var baseCampLabel: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text("Base Camp").lineLimit(1)
                if let place = store.baseCamp {
                    Text(place.guideName).font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } icon: { Image(systemName: "tent") }
    }
    @ViewBuilder private func row(_ destination: Destination, _ title: String, _ symbol: String,
                                  color: Color? = nil, count: Int? = nil) -> some View {
        let label = HStack {
            Label { Text(title).lineLimit(2) } icon: { Image(systemName: symbol).foregroundStyle(color ?? .accentColor) }
            Spacer()
            if let count, count > 0, !wide { Text("\(count)").font(.subheadline).foregroundStyle(.secondary) }
        }
        if wide { NavigationLink(value: destination) { label } }
        else { NavigationLink(value: Route.destination(destination)) { label } }
    }
}

extension PlaceStatusGroup {
    var symbol: String {
        switch self {
        case .listed: "checkmark.circle"
        case .comingSoon: "sparkles"
        case .temporarilyClosed: "pause.circle"
        case .closed: "xmark.circle"
        case .unlisted: "archivebox"
        }
    }
}

/// The screen for one destination, shared by the sidebar's detail column and the tab stacks.
struct DestinationView: View {
    let destination: Destination
    var mapRequest = 0
    var nearMeRequest: Binding<Bool> = .constant(false)
    @Environment(\.navigate) private var navigate
    @EnvironmentObject private var store: SpotterStore
    @State private var showBaseCampPicker = false
    var body: some View {
        switch destination {
        case .trips: TripsView()
        case .lists: ListsView()
        case .receipts: ReceiptsView()
        case .regions: RegionsView()
        case .data: LocationDataView()
        case .glossary: GlossaryView()
        case .baseCamp:
            if let place = store.baseCamp {
                PlaceDetail(placeID: place.id)
            } else {
                ContentUnavailableView {
                    Label("No Base Camp", systemImage: "tent")
                } description: {
                    Text("Choose a place to be your Base Camp.")
                } actions: {
                    Button("Choose Base Camp") { showBaseCampPicker = true }
                }
                .navigationTitle("Base Camp").inlineNavigationTitle()
                .sheet(isPresented: $showBaseCampPicker) { BaseCampPicker().spotterEnvironment(store) }
            }
        case .settings: EmptyView()
        case .map:
            CategoryBrowseView(kind: nil, open: { navigate(.place($0.id)) }, back: nil, mapRequest: mapRequest,
                               nearMeRequest: nearMeRequest)
                .navigationTitle("Map").hiddenNavigationBar()
        default: GalleryView(destination: destination)
        }
    }
}

/// The RivSpotter route mark from the app icon. The desktop preview has no asset catalog,
/// so it shows nothing there.
struct BrandMark: View {
    var size: CGFloat = 28
    var body: some View {
        #if os(iOS)
        if let image = UIImage(named: "BrandMark") {
            Image(uiImage: image).resizable().scaledToFit()
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
                .accessibilityHidden(true)
        }
        #endif
    }
}

extension View {
    /// Adds the brand mark: beside the app name at the top of the iPad and Mac sidebar, and on its
    /// own in the top-left corner of each iPhone tab's first screen.
    func brandHeader(showsName: Bool) -> some View {
        #if os(iOS)
        toolbar {
            if showsName {
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) { BrandMark(size: 26); Text("RivSpotter").font(.headline) }
                        .accessibilityElement(children: .combine).accessibilityLabel("RivSpotter")
                }
            } else {
                ToolbarItem(placement: .topBarLeading) { BrandMark().accessibilityLabel("RivSpotter") }
            }
        }
        #else
        self
        #endif
    }
    func hiddenNavigationBar() -> some View {
        #if os(iOS)
        toolbar(.hidden, for: .navigationBar)
        #else
        self
        #endif
    }
}

// MARK: - Gallery

enum GalleryLayout: String, CaseIterable {
    case grid = "Grid", thumbnails = "Thumbnails", list = "List"
    var symbol: String {
        switch self { case .grid: "square.grid.2x2"; case .thumbnails: "photo"; case .list: "list.bullet" }
    }
}

enum GallerySort: String, CaseIterable {
    case name = "Name", region = "State", nearest = "Nearest", recent = "Recently Visited"
}

/// Narrows a gallery like Facades' Filter sheet. Empty sets mean "any".
struct GalleryFilter: Equatable {
    var types: Set<PlaceType> = []
    var features: Set<String> = []
    var statuses: Set<PlaceStatusGroup> = []
    var regions: Set<String> = []
    var count: Int { types.count + features.count + statuses.count + regions.count }
    func matches(_ place: Place) -> Bool {
        (types.isEmpty || !types.isDisjoint(with: place.browseTypes))
            && (features.isEmpty || !features.isDisjoint(with: place.siteFeatures))
            && (statuses.isEmpty || statuses.contains(place.statusGroup))
            && (regions.isEmpty || regions.contains(place.region))
    }
}

/// Facades' "All Stores": centered title, a "…" view-options menu, search, and a photo grid,
/// thumbnail column, or list. Type, feature, and status pages add a "This (n) | Other (n)" switch.
struct GalleryView: View {
    let destination: Destination
    @EnvironmentObject private var store: SpotterStore
    @EnvironmentObject private var location: LocationService
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("galleryLayout") private var layout = GalleryLayout.grid.rawValue
    @AppStorage private var storedSort: String
    @State private var search = ""
    @State private var filter = GalleryFilter()
    @State private var showFilter = false
    @State private var showOther = false
    @State private var width: CGFloat = 400
    @Environment(\.dynamicTypeSize) private var typeSize
    private var palette: GuidePalette { .init(scheme: scheme) }
    init(destination: Destination) {
        self.destination = destination
        // Visited remembers its own order and starts with the most recent visit.
        let visited = destination.isVisited
        _storedSort = AppStorage(wrappedValue: visited ? GallerySort.recent.rawValue : GallerySort.name.rawValue,
                                 visited ? "visitedSort" : "gallerySort")
    }

    private var title: String {
        switch destination {
        case .all: "All Locations"
        case .visited: "Visited"
        case .visitedType(let type): "Visited \(type == .ran ? "RAN" : type.browseTitle)"
        case .saved: "Saved"
        case .type(let type): type.browseTitle
        case .feature(let feature): feature
        case .status(let status): status.rawValue
        case .region(let code): RegionNames.name(code)
        default: "Locations"
        }
    }
    private var membership: ((Place) -> Bool)? {
        switch destination {
        case .type(let type): { $0.browseTypes.contains(type) }
        case .feature(let feature): { $0.siteFeatures.contains(feature) }
        case .status(let status): { $0.statusGroup == status }
        default: nil
        }
    }
    private var base: [Place] {
        switch destination {
        case .visited: store.visitedPlaces
        case .visitedType(let type): store.visitedPlaces.filter { $0.browseTypes.contains(type) }
        case .saved: store.journal.savedPlaces.map(store.currentPlace)
        case .region(let code): store.places.filter { $0.region == code }
        default: store.places
        }
    }
    private var sort: GallerySort {
        let value = GallerySort(rawValue: storedSort) ?? .name
        return value == .recent && !destination.isVisited ? .name : value
    }
    private var shown: [Place] {
        var list = base
        if let membership { list = list.filter { showOther ? !membership($0) : membership($0) } }
        list = list.filter { $0.matches(search) && filter.matches($0) }
        switch sort {
        case .name: return list.sorted { $0.guideName.localizedStandardCompare($1.guideName) == .orderedAscending }
        case .region: return list.sorted { ($0.region, $0.city, $0.guideName) < ($1.region, $1.city, $1.guideName) }
        case .recent: return list
        case .nearest:
            return location.nearestFirst(list)
        }
    }
    private func subtitle(_ place: Place) -> String? {
        if sort == .nearest, let distance = location.distanceLabel(to: place) { return "\(distance) · \(place.region)" }
        if destination.isVisited, let visit = store.visits(to: place).first {
            return visit.visitedAt.formatted(date: .long, time: .omitted)
        }
        return nil
    }

    var body: some View {
        let places = shown
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let membership {
                    Picker("Show", selection: $showOther) {
                        Text("\(title) (\(base.filter(membership).count))").tag(false)
                        Text("Other (\(base.filter { !membership($0) }.count))").tag(true)
                    }.pickerStyle(.segmented)
                }
                if filter.count > 0 || sort == .nearest {
                    HStack {
                        Text(sort == .nearest && location.location != nil ? "\(places.count) locations · nearest first" : "\(places.count) locations")
                        Spacer()
                        if filter.count > 0 { Button("Clear Filters") { filter = GalleryFilter() }.fontWeight(.semibold) }
                    }.font(.footnote).foregroundStyle(.secondary)
                }
                if sort == .nearest, location.location == nil {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(location.requesting ? "Finding your location. Showing places by name for now." :
                             "Nearest is unavailable. Showing places by name.")
                        if let message = location.message { Text(message) }
                        if !location.requesting {
                            Button("Try Nearest Again") { location.request() }.fontWeight(.semibold)
                            #if os(iOS)
                            if location.needsSettings, let url = URL(string: UIApplication.openSettingsURLString) {
                                Link("Location Settings", destination: url)
                            }
                            #endif
                        }
                    }.font(.footnote).foregroundStyle(.secondary)
                }
                if sort == .nearest, location.location != nil, location.requesting {
                    Text("Updating your location…").font(.footnote).foregroundStyle(.secondary)
                }
                if let notice = store.catalogBanner { Text(notice).font(.footnote).foregroundStyle(.secondary) }
                if places.isEmpty { emptyState } else { content(places) }
            }.padding(.horizontal, 16).padding(.bottom, 24)
                .background { GeometryReader { proxy in Color.clear.onAppear { width = proxy.size.width }
                    .onChange(of: proxy.size.width) { _, value in width = value } } }
        }
        .background(palette.paper)
        .onAppear { if sort == .nearest { location.resumeNearest() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && sort == .nearest { location.resumeNearest() }
        }
        .scrollDismissesKeyboard(.immediately)
        .refreshable { await store.refreshCatalog(force: true) }
        .fixedListTitle(title, background: palette.paper)
        .searchable(text: $search, prompt: "Find a location")
        .toolbar {
            ToolbarItem(placement: .primaryAction) { optionsMenu }
        }
        .sheet(isPresented: $showFilter) { FilterSheet(filter: $filter, places: base).spotterEnvironment(store) }
    }

    @ViewBuilder private func content(_ places: [Place]) -> some View {
        switch GalleryLayout(rawValue: layout) ?? .grid {
        case .grid:
            // Two columns on phones and narrow panes, like Facades; wider panes add a column per ~340 pt.
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: typeSize.isAccessibilitySize ? max(1, Int((width - 32) / 520)) : max(2, Int((width - 32) / 340))), spacing: 8) {
                ForEach(places) { place in link(place) { PlaceCard(place: place, subtitle: subtitle(place)) } }
            }
        case .thumbnails:
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: max(1, Int((width - 32) / 560))), spacing: 10) {
                ForEach(places) { place in link(place) { PlaceCard(place: place, subtitle: subtitle(place), aspect: 16 / 9) } }
            }
        case .list:
            LazyVStack(spacing: 0) {
                ForEach(places) { place in
                    link(place) { PlaceListRow(place: place, subtitle: subtitle(place)) }
                    if place.id != places.last?.id { Divider().padding(.leading, 104) }
                }
            }.padding(.horizontal, 12).padding(.vertical, 4)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
        }
    }
    private func link<Label: View>(_ place: Place, @ViewBuilder label: () -> Label) -> some View {
        NavigationLink(value: Route.place(place.id)) { label() }.buttonStyle(.plain)
    }

    private var optionsMenu: some View {
        Menu {
            Picker("Sort", selection: Binding(get: { sort.rawValue }, set: { value in
                storedSort = value
                if value == GallerySort.nearest.rawValue { location.request() }
            })) {
                ForEach(GallerySort.allCases.filter { $0 != .recent || destination.isVisited }, id: \.self) { option in
                    Label(option.rawValue, systemImage: option == .nearest ? "location" : option == .recent ? "clock" : "textformat")
                        .tag(option.rawValue)
                }
            }
            Picker("Layout", selection: $layout) {
                ForEach(GalleryLayout.allCases, id: \.self) { Label($0.rawValue, systemImage: $0.symbol).tag($0.rawValue) }
            }
            Divider()
            Button { showFilter = true } label: {
                Label(filter.count == 0 ? "Filter…" : "Filter (\(filter.count))…", systemImage: "line.3.horizontal.decrease")
            }
        } label: { Image(systemName: filter.count > 0 ? "ellipsis.circle.fill" : "ellipsis.circle") }
            .accessibilityLabel("View options")
    }

    @ViewBuilder private var emptyState: some View {
        let unfiltered = search.isEmpty && filter.count == 0
        if unfiltered && destination.isVisited {
            EmptyCollection(symbol: "checkmark.seal", title: "No Visits",
                            message: "Open any location and tap Visit to start your collection. Visits sync privately with iCloud.")
        } else if unfiltered && destination == .saved {
            EmptyCollection(symbol: "bookmark", title: "No Saved Places", message: "Tap the bookmark on any location to save it here.")
        } else {
            EmptyCollection(symbol: "magnifyingglass", title: "No Locations", message: "Try another search or clear your filters.")
        }
    }
}

/// Facades' empty state: an icon tile, a title, and one line of help.
struct EmptyCollection: View {
    let symbol: String
    let title: String
    let message: String
    var body: some View {
        VStack(spacing: 10) {
            IconTile(symbol: symbol, color: .visited, size: 64)
            Text(title).font(.title3.bold())
            Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: 360).frame(maxWidth: .infinity).padding(.vertical, 60)
    }
}

/// Facades' Filter sheet: two-column toggle buttons grouped by kind, with Clear and Done.
private struct FilterSheet: View {
    @Binding var filter: GalleryFilter
    let places: [Place]
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    group("Location Type", PlaceType.allCases.filter { type in places.contains { $0.browseTypes.contains(type) } },
                          title: { $0.browseTitle }, selected: \.types)
                    group("Site Feature", GlossaryEntry.features(in: places), title: { $0 }, selected: \.features)
                    group("Status", PlaceStatusGroup.allCases.filter { status in status != .listed && places.contains { $0.statusGroup == status } },
                          title: { $0.rawValue }, selected: \.statuses)
                    group("State or Province", Array(Set(places.map(\.region))).sorted(), title: { RegionNames.name($0) }, selected: \.regions)
                }.padding(16)
            }.background(GuidePalette(scheme: scheme).paper)
                .fixedListTitle("Filter", background: GuidePalette(scheme: scheme).paper)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Clear") { filter = GalleryFilter() }.disabled(filter.count == 0) }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
    }
    private func group<Value: Hashable>(_ heading: String, _ values: [Value], title: @escaping (Value) -> String,
                                        selected: WritableKeyPath<GalleryFilter, Set<Value>>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(heading).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(values, id: \.self) { value in
                    let on = filter[keyPath: selected].contains(value)
                    Button {
                        if on { filter[keyPath: selected].remove(value) } else { filter[keyPath: selected].insert(value) }
                    } label: {
                        Text(title(value)).font(.subheadline.weight(.medium)).lineLimit(2).multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: 40).padding(.horizontal, 6)
                            .foregroundStyle(on ? GuidePalette(scheme: scheme).onAccent : Color.accentColor)
                            .background(on ? Color.accentColor : Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                    }.buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
    }
}

// MARK: - Lists

/// Facades' Lists: visit statistics, then each collection with its count.
struct ListsView: View {
    @EnvironmentObject private var store: SpotterStore
    @EnvironmentObject private var sync: CloudSyncStatus
    @Environment(\.colorScheme) private var scheme
    @Environment(\.sidebarVisible) private var wide
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showBaseCampPicker = false
    @State private var contentWidth: CGFloat = 0
    private var palette: GuidePalette { .init(scheme: scheme) }
    var body: some View {
        let visited = store.visitedPlaces
        let inDirectory = visited.filter { place in store.places.contains { $0.id == place.id } }.count
        let share = store.places.isEmpty ? 0 : Double(inDirectory) / Double(store.places.count)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    StatTile(value: "\(visited.count)", label: "Places Visited", symbol: "checkmark.seal.fill")
                    StatTile(value: share.formatted(.percent.precision(.fractionLength(1))), label: "Of All Locations")
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10),
                                         count: wide && contentWidth >= 680 && !typeSize.isAccessibilitySize ? 2 : 1), spacing: 10) {
                    listRow(.receipts, "Visit Receipts", "ticket.fill", .gray, store.visits.count)
                    listRow(.visited, "Visited", "checkmark.seal.fill", .visited, visited.count)
                    listRow(.saved, "Saved", "bookmark.fill", palette.accent, store.journal.savedPlaces.count)
                    if let camp = store.baseCamp {
                        NavigationLink(value: Route.place(camp.id)) { collectionLabel("Base Camp", "tent.fill", .brown, detail: camp.guideName) }
                            .buttonStyle(.plain)
                    } else {
                        Button { showBaseCampPicker = true } label: { collectionLabel("Base Camp", "tent.fill", .brown, detail: "Choose") }
                            .buttonStyle(.plain)
                    }
                }
                Text("Visited by Type").font(.headline).padding(.top, 10)
                VStack(spacing: 0) {
                    ForEach(PlaceType.allCases) { type in
                        let total = store.places.filter { $0.browseTypes.contains(type) }.count
                        let mine = visited.filter { $0.browseTypes.contains(type) }.count
                        NavigationLink(value: Route.destination(.visitedType(type))) {
                            HStack(spacing: 10) {
                                IconTile(symbol: type.symbol, color: type.browseColor(in: scheme))
                                Text(type.browseTitle).font(.subheadline)
                                Spacer()
                                Text("\(mine) of \(total)").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                            }.padding(.vertical, 10).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        if type != PlaceType.allCases.last { Divider().padding(.leading, 34) }
                    }
                }.padding(.horizontal, 12).background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                VStack(alignment: .leading, spacing: 8) {
                    if let notice = store.storageNotice {
                        Label(notice, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.secondary)
                    }
                    Label(sync.title, systemImage: "icloud").font(.footnote).foregroundStyle(.secondary)
                    Text("Visits, notes, saved places, and Base Camp are private and sync only with your iCloud account.")
                        .font(.footnote).foregroundStyle(.secondary)
                    if !store.visits.isEmpty || !store.journal.savedPlaces.isEmpty { ExportJournalButton() }
                }.padding(.top, 10)
            }.padding(16).frame(maxWidth: 900)
                .background {
                    GeometryReader { proxy in
                        Color.clear.onAppear { contentWidth = proxy.size.width }
                            .onChange(of: proxy.size.width) { _, width in contentWidth = width }
                    }
                }
                .frame(maxWidth: .infinity)
        }
        .background(palette.paper)
        .fixedListTitle("Lists", background: palette.paper)
        .sheet(isPresented: $showBaseCampPicker) { BaseCampPicker().spotterEnvironment(store) }
    }
    private func listRow(_ destination: Destination, _ title: String, _ symbol: String, _ color: Color, _ count: Int) -> some View {
        NavigationLink(value: Route.destination(destination)) { collectionLabel(title, symbol, color, count: count) }.buttonStyle(.plain)
    }
    private func collectionLabel(_ title: String, _ symbol: String, _ color: Color, count: Int? = nil, detail: String? = nil) -> some View {
        HStack(spacing: 10) {
            IconTile(symbol: symbol, color: color)
            if let detail {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.body.weight(.semibold))
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text(title).font(.body.weight(.semibold))
                Spacer()
            }
            if let count {
                Text("\(count)").font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(color == palette.accent ? palette.onAccent : .white)
                    .padding(.horizontal, 8).padding(.vertical, 2).background(color, in: Capsule())
            }
        }.padding(12).frame(maxWidth: .infinity)
            .background(color.opacity(scheme == .dark ? 0.22 : 0.12), in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
    }
}

private struct StatTile: View {
    let value: String
    let label: String
    var symbol: String? = nil
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        VStack(spacing: 2) {
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).foregroundStyle(Color.visited).font(.title3) }
                Text(value).font(.title.bold().monospacedDigit()).foregroundStyle(GuidePalette(scheme: scheme).accent)
            }
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        }.frame(maxWidth: .infinity, minHeight: 76)
            .background(GuidePalette(scheme: scheme).surface, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)
    }
}

// MARK: - States & Provinces

struct RegionsView: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        List {
            ForEach(["US", "CA"], id: \.self) { country in
                let regions = Dictionary(grouping: store.places.filter { $0.country == country }, by: \.region)
                if !regions.isEmpty {
                    Section(country == "US" ? "United States" : "Canada") {
                        ForEach(regions.keys.sorted { RegionNames.name($0) < RegionNames.name($1) }, id: \.self) { code in
                            NavigationLink(value: Route.destination(.region(code))) {
                                HStack(spacing: 10) {
                                    Text(code).font(.caption.weight(.bold)).foregroundStyle(.white)
                                        .frame(minWidth: 36).padding(.vertical, 3)
                                        .background(country == "US" ? GuidePalette(scheme: scheme).accent : .blue, in: Capsule())
                                    Text(RegionNames.name(code))
                                    Spacer()
                                    CountCapsule(count: regions[code]?.count ?? 0)
                                }
                            }
                        }
                    }
                }
            }
            Section { } footer: { Text("Counts include every listed location, including coming-soon locations.") }
        }
        .fixedListTitle("States & Provinces", background: GuidePalette(scheme: scheme).paper)
    }
}

struct CountCapsule: View {
    let count: Int
    var body: some View {
        Text("\(count)").font(.caption.weight(.bold).monospacedDigit()).foregroundStyle(.black.opacity(0.8))
            .padding(.horizontal, 9).padding(.vertical, 2).background(Color.visited, in: Capsule())
    }
}

enum RegionNames {
    private static let names: [String: String] = [
        "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
        "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia",
        "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas",
        "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts",
        "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
        "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico",
        "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma",
        "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota",
        "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
        "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "PR": "Puerto Rico",
        "AB": "Alberta", "BC": "British Columbia", "MB": "Manitoba", "NB": "New Brunswick",
        "NL": "Newfoundland and Labrador", "NS": "Nova Scotia", "ON": "Ontario", "PE": "Prince Edward Island",
        "QC": "Quebec", "SK": "Saskatchewan", "NT": "Northwest Territories", "NU": "Nunavut", "YT": "Yukon"
    ]
    static func name(_ code: String) -> String { names[code] ?? code }
}

// MARK: - Glossary

/// Plain definitions for location types and the site features the directory publishes.
struct GlossaryEntry: Identifiable, Hashable {
    let id: String
    let title: String
    let kind: String
    let symbol: String
    let color: Color
    let text: String
    let destination: Destination

    static func type(_ type: PlaceType) -> GlossaryEntry {
        let text: String
        switch type {
        case .ran: text = "Rivian’s DC fast-charging network for road trips. Many sites are open to other EVs; check connector compatibility before you go."
        case .waypoint: text = "Rivian’s Level 2 chargers at hosts such as hotels, parks, and restaurants, suited to longer stops."
        case .space: text = "Rivian’s retail locations, where you can see vehicles and talk with Rivian staff."
        case .demo: text = "Locations that offer Rivian demo drives. Booking may be required."
        case .service: text = "Rivian locations that service vehicles, usually by appointment."
        case .outpost: text = "Rivian charging outposts: charging sites in scenic places, often with their own amenities."
        }
        return GlossaryEntry(id: "type:\(type.rawValue)", title: type.browseTitle, kind: "Location Type", symbol: type.symbol,
                             color: Color(hex: type.mapColorHex), text: text, destination: .type(type))
    }

    static func feature(_ feature: String) -> GlossaryEntry {
        let (symbol, color, text): (String, Color, String) = switch feature {
        case "DC Fast Charging": ("bolt.fill", Color(hex: PlaceType.ran.mapColorHex), "Direct-current fast charging for quick road-trip stops.")
        case "Level 2 Charging": ("powerplug.fill", Color(hex: PlaceType.waypoint.mapColorHex), "Alternating-current charging suited to longer stops, such as an overnight stay or a meal.")
        case "Open to Other EVs", "Open to All": ("car.2.fill", .teal, "Listed as open to EVs from other makers. Check connector compatibility and the host’s access rules.")
        case "Rivian Vehicles Only": ("lock.fill", .gray, "Rivian lists these chargers for Rivian vehicles only. Other EVs can’t charge here.")
        case "Charging", "Charging outpost": ("bolt.fill", Color(hex: PlaceType.outpost.mapColorHex), "Rivian lists charging at this location.")
        case "Service coming soon": ("wrench.and.screwdriver", Color(hex: PlaceType.service.mapColorHex), "Rivian lists service at this location as coming soon.")
        case "Plug & Charge": ("cable.connector", .blue, "Charging starts when a supported vehicle with a linked account plugs in, without a card or app.")
        case "Trailer OK": ("arrow.left.and.right", .brown, "Listed as accommodating vehicles towing a trailer.")
        case "Coffee": ("cup.and.saucer.fill", .brown, "Coffee is listed at or near this location.")
        case "Food": ("fork.knife", .orange, "Food is listed at or near this location.")
        case "Lodging": ("bed.double.fill", .indigo, "Lodging is listed at or near this location.")
        case "Restroom": ("figure.dress.line.vertical.figure", .cyan, "A restroom is listed at or near this location.")
        case "See vehicles": ("car.fill", Color(hex: PlaceType.space.mapColorHex), "Rivian vehicles are listed as on display.")
        case "Demo drives": ("steeringwheel", Color(hex: PlaceType.demo.mapColorHex), "Demo drives are listed as available. Booking may be required.")
        case "Service appointments": ("wrench.and.screwdriver.fill", Color(hex: PlaceType.service.mapColorHex), "Rivian service is listed as available by appointment.")
        default: ("sparkles", .pink, "Listed by Rivian for this location.")
        }
        return GlossaryEntry(id: "feature:\(feature)", title: feature, kind: "Site Feature", symbol: symbol, color: color,
                             text: text, destination: .feature(feature))
    }

    /// Tags that stay on place pages but aren't browsable features: "Charging" and "Charging outpost"
    /// repeat what the location type already says, and "Service coming soon" is a status.
    static let notBrowsable: Set<String> = ["Charging", "Charging outpost", "Service coming soon"]

    /// Browsable features present in the directory, most common first.
    static func features(in places: [Place]) -> [String] {
        var counts: [String: Int] = [:]
        for feature in places.flatMap(\.siteFeatures) where !notBrowsable.contains(feature) { counts[feature, default: 0] += 1 }
        return counts.keys.sorted { counts[$0]! == counts[$1]! ? $0 < $1 : counts[$0]! > counts[$1]! }
    }
}

struct GlossaryView: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @State private var kind = "All"
    var body: some View {
        let entries = (kind == "Site Features" ? [] : PlaceType.allCases.map(GlossaryEntry.type))
            + (kind == "Location Types" ? [] : GlossaryEntry.features(in: store.places).map(GlossaryEntry.feature))
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Picker("Show", selection: $kind) {
                    ForEach(["All", "Location Types", "Site Features"], id: \.self) { Text($0).tag($0) }
                }.pickerStyle(.segmented)
                ForEach(entries) { entry in
                    NavigationLink(value: Route.destination(entry.destination)) { GlossaryRow(entry: entry) }.buttonStyle(.plain)
                }
            }.padding(16).frame(maxWidth: 760).frame(maxWidth: .infinity)
        }.background(GuidePalette(scheme: scheme).paper)
            .fixedListTitle("Glossary", background: GuidePalette(scheme: scheme).paper)
    }
}

private struct GlossaryRow: View {
    let entry: GlossaryEntry
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            IconTile(symbol: entry.symbol, color: entry.color, size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text(entry.title).font(.headline)
                Text(entry.kind).font(.caption).foregroundStyle(.secondary)
                Text(entry.text).font(.subheadline).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
        }.padding(14).background(GuidePalette(scheme: scheme).surface, in: RoundedRectangle(cornerRadius: 14))
            .contentShape(Rectangle())
    }
}

/// Opened from a place's type pill or feature chip, like Facades' design-style sheet.
struct GlossarySheet: View {
    let entry: GlossaryEntry
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.navigate) private var navigate
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let count = store.places.filter { place in
            switch entry.destination {
            case .type(let type): place.browseTypes.contains(type)
            case .feature(let feature): place.siteFeatures.contains(feature)
            default: false
            }
        }.count
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                LinearGradient(colors: [entry.color, entry.color.opacity(0.65)], startPoint: .topLeading, endPoint: .bottomTrailing)
                Image(systemName: entry.symbol).font(.system(size: 64, weight: .light)).foregroundStyle(.white.opacity(0.9))
            }.frame(height: 180).overlay(alignment: .topTrailing) {
                Button { dismiss() } label: {
                    Image(systemName: "xmark.circle.fill").font(.title2).symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.3))
                }.buttonStyle(.plain).padding(12).accessibilityLabel("Close")
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(entry.title).font(.title2.bold())
                Text(entry.kind).font(.subheadline).foregroundStyle(.secondary)
                Text(entry.text).font(.body).padding(.top, 6).fixedSize(horizontal: false, vertical: true)
                Button {
                    dismiss(); navigate(.destination(entry.destination))
                } label: { Label("Browse \(count) \(count == 1 ? "Location" : "Locations")", systemImage: "square.grid.2x2").cardButton(prominent: true) }
                    .buttonStyle(.plain).padding(.top, 14)
            }.padding(20)
            Spacer(minLength: 0)
        }.background(GuidePalette(scheme: scheme).paper)
            .presentationDetents([.medium, .large])
    }
}

// MARK: - Base Camp

struct BaseCampPicker: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var search = ""
    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Base Camp is the location you think of as home, like the charger you use most or your Service Center. It syncs privately with iCloud.")
                        .font(.footnote).foregroundStyle(.secondary)
                    if store.baseCamp != nil {
                        Button("Remove Base Camp", role: .destructive) {
                            if store.perform({ try $0.setBaseCamp(nil) }) { dismiss() }
                        }
                    }
                }
                Section {
                    ForEach(store.places.filter { $0.matches(search) }
                        .sorted { $0.guideName.localizedStandardCompare($1.guideName) == .orderedAscending }) { place in
                        Button {
                            if store.perform({ try $0.setBaseCamp(place) }) { dismiss() }
                        } label: {
                            HStack(spacing: 10) {
                                PlaceImageView(place: place).frame(width: 52, height: 34).clipShape(RoundedRectangle(cornerRadius: 5))
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(place.guideName).font(.subheadline.weight(.semibold))
                                    Text("\(place.cardCaption) · \(place.cardSubtitle)").font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if store.isBaseCamp(place) { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }
            .searchable(text: $search, prompt: "Find a location")
            .fixedListTitle("Choose Base Camp", background: GuidePalette(scheme: scheme).paper)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

// MARK: - Private trips

struct TripsView: View {
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.colorScheme) private var scheme
    @State private var newTrip = false
    @State private var name = ""
    @State private var error: String?
    var body: some View {
        List {
            Section {
                if store.trips.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Label("Your trips start here", systemImage: "point.topleft.down.to.point.bottomright.curvepath").font(.headline)
                        Text("Collect Rivian places, record your visits, and keep a recap of the journey.")
                            .foregroundStyle(.secondary)
                        Button("Create a Trip") { newTrip = true }.buttonStyle(.borderedProminent)
                            .disabled(!store.tripsAvailable)
                    }.padding(.vertical, 16)
                } else {
                    ForEach(store.trips.sorted { $0.createdAt > $1.createdAt }) { trip in
                        NavigationLink(value: Route.trip(trip.id)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(trip.name).font(.headline)
                                Text("\(trip.stops.count) \(trip.stops.count == 1 ? "stop" : "stops")")
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }.padding(.vertical, 5)
                        }
                    }
                }
            } footer: {
                Text("Trips are stored privately on this device and work offline. Visits stay in your private journal.")
            }
        }
        .fixedListTitle("Trips", background: GuidePalette(scheme: scheme).paper)
        .toolbar { ToolbarItem(placement: .primaryAction) {
            Button { newTrip = true } label: { Label("New Trip", systemImage: "plus") }
                .disabled(!store.tripsAvailable)
        } }
        .alert("New Trip", isPresented: $newTrip) {
            TextField("Trip name", text: $name)
            Button("Cancel", role: .cancel) { name = "" }
            Button("Create") {
                if store.performTrip({ _ = try $0.create(name: name) }) { name = "" }
                else { error = store.takeError() }
            }
        } message: { Text("Give your trip a name.") }
        .actionError($error)
    }
}

struct TripDetailView: View {
    let tripID: UUID
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var adding = false
    @State private var checking: TripStop?
    @State private var editing: Visit?
    @State private var receipt: Visit?
    @State private var error: String?
    @State private var confirmDelete = false
    private var trip: Trip? { store.trips.first { $0.id == tripID } }
    private func visit(_ stop: TripStop) -> Visit? { store.visits.first { $0.id == stop.visitID } }
    var body: some View {
        Group {
            if let trip {
                List {
                    Section {
                        if trip.stops.isEmpty {
                            Text("Add places from the directory to start planning.").foregroundStyle(.secondary)
                        }
                        ForEach(Array(trip.stops.enumerated()), id: \.element.id) { index, stop in
                            let place = store.currentPlace(stop.place)
                            VStack(alignment: .leading, spacing: 8) {
                                NavigationLink(value: Route.place(place.id)) {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(place.guideName).font(.headline)
                                        Text(place.cardSubtitle).font(.subheadline).foregroundStyle(.secondary)
                                    }
                                }
                                HStack {
                                    if let visit = visit(stop) {
                                        Button("Edit Visit") { editing = visit }
                                        Button("Receipt") { receipt = visit }
                                    } else {
                                        Button("Log Visit") { checking = stop }
                                        let existing = store.visits(to: place)
                                        if !existing.isEmpty {
                                            Menu("Link Visit") {
                                                ForEach(existing) { visit in
                                                    Button(visit.visitedAt.formatted(date: .abbreviated, time: .omitted)) {
                                                        run { try $0.attach(visit: visit.id, to: stop.id, in: tripID) }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Spacer()
                                    Button { run { try $0.moveStop(in: tripID, from: index, to: index - 1) } } label: { Image(systemName: "arrow.up").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle()) }
                                        .disabled(index == 0).accessibilityLabel("Move \(place.guideName) up")
                                    Button { run { try $0.moveStop(in: tripID, from: index, to: index + 1) } } label: { Image(systemName: "arrow.down").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle()) }
                                        .disabled(index == trip.stops.count - 1).accessibilityLabel("Move \(place.guideName) down")
                                    Button(role: .destructive) { run { try $0.removeStop(in: tripID, place: stop.id) } } label: { Image(systemName: "trash").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle()) }
                                        .accessibilityLabel("Remove \(place.guideName) from trip")
                                }.buttonStyle(.borderless).font(.subheadline)
                            }.padding(.vertical, 5)
                        }
                        Button { adding = true } label: { Label("Add a Stop", systemImage: "plus") }
                    } header: { Text("Stops") }
                    Section("Trip Recap") {
                        let visitCount = trip.stops.filter { visit($0) != nil }.count
                        Text("\(trip.stops.count) \(trip.stops.count == 1 ? "stop" : "stops") · \(visitCount) \(visitCount == 1 ? "visit" : "visits") recorded")
                        if !trip.stops.isEmpty { Text(recapStops(trip)) }
                        ShareLink(item: recap(trip)) { Label("Share Trip Recap", systemImage: "square.and.arrow.up") }
                        Text("The recap shares places and visit dates, not your private notes.").font(.caption).foregroundStyle(.secondary)
                    }
                    Section {
                        Button("Delete Trip", role: .destructive) { confirmDelete = true }
                    }
                }.fixedListTitle(trip.name, background: GuidePalette(scheme: scheme).paper)
            } else { ContentUnavailableView("Trip Unavailable", systemImage: "map") }
        }
        .sheet(isPresented: $adding) { TripStopPicker(tripID: tripID).spotterEnvironment(store) }
        .sheet(item: $checking) { stop in
            CheckInView(place: store.currentPlace(stop.place)) { visit in
                if !store.performTrip({ try $0.attach(visit: visit.id, to: stop.id, in: tripID) }) {
                    error = "Your visit was saved in your journal, but couldn’t be linked to this trip. Use Link Visit to try again."
                    _ = store.takeError()
                }
            }.spotterEnvironment(store)
        }
        .sheet(item: $editing) { VisitEditor(visit: $0).spotterEnvironment(store) }
        .sheet(item: $receipt) { ReceiptSheet(visits: [$0], start: $0.id).spotterEnvironment(store) }
        .confirmationDialog("Delete this trip?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Trip", role: .destructive) {
                if store.performTrip({ try $0.delete(id: tripID) }) { dismiss() }
                else { error = store.takeError() }
            }
        } message: {
            Text("This deletes the trip and its stop links. Your visits and private notes stay in your journal.")
        }
        .actionError($error)
    }
    private func run(_ action: (TripStore) throws -> Void) {
        if !store.performTrip(action) { error = store.takeError() }
    }
    private func recap(_ trip: Trip) -> String {
        "\(trip.name)\n\(recapStops(trip))\n\nRivSpotter"
    }
    private func recapStops(_ trip: Trip) -> String {
        trip.stops.map { stop in
            let suffix = visit(stop).map { " · Visited " + $0.visitedAt.formatted(date: .abbreviated, time: .omitted) } ?? ""
            return "• " + store.currentPlace(stop.place).guideName + suffix
        }.joined(separator: "\n")
    }
}

private struct TripStopPicker: View {
    let tripID: UUID
    @EnvironmentObject private var store: SpotterStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var search = ""
    @State private var error: String?
    var body: some View {
        NavigationStack {
            List(store.places.filter { $0.matches(search) }.sorted { $0.guideName.localizedStandardCompare($1.guideName) == .orderedAscending }) { place in
                Button {
                    if store.performTrip({ try $0.add(place: place, to: tripID) }) { dismiss() }
                    else { error = store.takeError() }
                } label: {
                    VStack(alignment: .leading) {
                        Text(place.guideName)
                        Text(place.cardSubtitle).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .searchable(text: $search, prompt: "Find a location")
            .fixedListTitle("Add a Stop", background: GuidePalette(scheme: scheme).paper)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .actionError($error)
        }
        #if os(macOS)
        .frame(width: 440, height: 640)
        #endif
    }
}
