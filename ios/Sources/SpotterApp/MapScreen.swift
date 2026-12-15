import SwiftUI
import MapKit
#if SWIFT_PACKAGE
import SpotterCore
#endif

struct CategoryBrowseView: View {
    let kind: PlaceType?
    let open: (Place) -> Void
    let back: (() -> Void)?
    @EnvironmentObject private var store: SpotterStore
    @EnvironmentObject private var location: LocationService
    @Environment(\.colorScheme) private var scheme
    @State private var search = ""
    @FocusState private var searchFocused: Bool
    @State private var showMap: Bool
    @State private var unmappedOnly = false
    let mapRequest: Int
    /// Set from outside (a widget link) to turn Near Me on; cleared once it's on.
    @Binding var nearMeRequest: Bool
    @State private var filters = PlaceFilter()
    @State private var showFilters = false
    @State private var nearby = false
    @ScaledMetric(relativeTo: .body) private var cardWidth = 160.0
    private var palette: GuidePalette { .init(scheme: scheme) }
    init(kind: PlaceType?, open: @escaping (Place) -> Void, back: (() -> Void)?, mapRequest: Int = 0,
         nearMeRequest: Binding<Bool> = .constant(false)) {
        self.kind = kind; self.open = open; self.back = back; self.mapRequest = mapRequest; _nearMeRequest = nearMeRequest
        _showMap = State(initialValue: kind == nil)
    }
    private var places: [Place] {
        let matches = store.places.filter { (kind == nil || $0.browseTypes.contains(kind!)) && $0.matches(search) && filters.matches($0, saved: store.isSaved($0)) }
        guard nearby, location.location != nil else { return matches }
        return matches.sorted {
            let first = location.distance(to: $0) ?? .greatestFiniteMagnitude
            let second = location.distance(to: $1) ?? .greatestFiniteMagnitude
            return first == second ? $0.name < $1.name : first < second
        }
    }
    private var visiblePlaces: [Place] { unmappedOnly ? places.filter { !$0.hasMapCoordinates } : places }
    private func returnToMap() {
        searchFocused = false
        unmappedOnly = false
        showMap = true
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    if unmappedOnly {
                        Button(action: returnToMap) { Label("Back to Map", systemImage: "chevron.left").font(.subheadline.weight(.semibold)).frame(minHeight: 44) }
                            .buttonStyle(.plain)
                    } else if let back {
                        Button(action: back) { Image(systemName: "chevron.left").frame(width: 32, height: 44) }
                            .buttonStyle(.plain).accessibilityLabel("Back to Browse")
                    }
                    if !unmappedOnly { Text(kind?.browseTitle ?? "Map").guideFont(17, .semibold).lineLimit(1) }
                    Spacer()
                    Button {
                        if nearby { nearby = false; location.cancel() } else { nearby = true; location.request() }
                    } label: {
                        Image(systemName: nearby ? "location.fill" : "location").frame(width: 44, height: 44)
                            .foregroundStyle(nearby ? GuidePalette.charcoal : palette.ink)
                            .background(nearby ? GuidePalette.yellow : .clear, in: Circle())
                    }.buttonStyle(.plain)
                        .accessibilityLabel(location.requesting ? "Locating, tap to stop" : "Near me")
                        .accessibilityAddTraits(nearby ? .isSelected : [])
                    Button {
                        if showMap { searchFocused = false; showMap = false } else { returnToMap() }
                    } label: {
                        Image(systemName: showMap ? (kind == nil ? "list.bullet" : "square.grid.2x2") : "map").frame(width: 44, height: 44)
                    }.buttonStyle(.plain).accessibilityLabel(showMap ? (kind == nil ? "Show list" : "Show gallery") : "Show map")
                }
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass").foregroundStyle(palette.secondary)
                    TextField("Find a location", text: $search).textFieldStyle(.plain).guideFont(15).submitLabel(.search)
                        .focused($searchFocused).onSubmit { searchFocused = false }
                        .accessibilityLabel("Search \(kind?.browseTitle ?? "all locations")")
                    if !search.isEmpty {
                        Button { search = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .buttonStyle(.plain).accessibilityLabel("Clear category search")
                    }
                }.padding(.horizontal, 12).frame(minHeight: 46)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.line, lineWidth: 1))
                HStack {
                    Text(nearby && location.location != nil ? "\(visiblePlaces.count) \(visiblePlaces.count == 1 ? "location" : "locations") · Nearest first" : "\(visiblePlaces.count) \(visiblePlaces.count == 1 ? "location" : "locations")")
                        .guideFont(13).foregroundStyle(palette.secondary)
                    Spacer()
                    Button { searchFocused = false; showFilters = true } label: {
                        Label(filters.activeCount == 0 ? "Filters" : "Filters (\(filters.activeCount))", systemImage: "line.3.horizontal.decrease")
                            .font(.subheadline.weight(.semibold)).frame(minHeight: 36)
                    }.buttonStyle(.plain).accessibilityLabel("Filter locations")
                }
                if unmappedOnly {
                    Text("Locations without map pins").font(.headline)
                    Text("These listings do not have verified coordinates yet. Published addresses and other details are still available.")
                        .font(.caption).foregroundStyle(palette.secondary)
                }
                if filters.activeCount > 0 {
                    HStack {
                        Text([filters.type?.displayName, filters.status == .all ? nil : filters.status.rawValue,
                              filters.region.isEmpty ? nil : filters.region, filters.savedOnly ? "Saved" : nil].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(palette.secondary)
                        Spacer()
                        Button("Clear") { filters = PlaceFilter() }.font(.caption.weight(.semibold))
                    }
                }
                if let notice = store.catalogBanner { Text(notice).guideFont(13).foregroundStyle(palette.secondary) }
                if nearby, let message = location.message {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(message).guideFont(12).foregroundStyle(palette.secondary)
                        HStack {
                            Button("Try Again") { location.request() }.buttonStyle(.plain)
                            #if os(iOS)
                            if location.needsSettings, let url = URL(string: UIApplication.openSettingsURLString) {
                                Link("Open Settings", destination: url)
                            }
                            #endif
                        }.guideFont(12, .semibold)
                    }
                }
            }.padding(.horizontal, 16).padding(.top, 0).padding(.bottom, 10)
            if showMap {
                ZStack {
                    PlacesMap(places: places, open: open, userLocation: nearby ? location.location : nil)
                    if places.isEmpty {
                        ContentUnavailableView("No matching locations", systemImage: "mappin.slash", description: Text("Try another search or clear your filters."))
                            .background(.regularMaterial)
                    } else if !places.contains(where: \.hasMapCoordinates) {
                        ContentUnavailableView("No map pins available", systemImage: "mappin.slash", description: Text("Switch to the list to view these locations."))
                            .background(.regularMaterial)
                    }
                }
                if places.contains(where: { !$0.hasMapCoordinates }) {
                    Button { searchFocused = false; unmappedOnly = true; showMap = false } label: {
                        Text("\(places.filter { !$0.hasMapCoordinates }.count) without a map pin · View list")
                            .font(.caption).frame(maxWidth: .infinity, minHeight: 36)
                    }
                }
                MapKey().padding(.horizontal, 12).padding(.vertical, 10).background(palette.surface)
            } else {
                ScrollView {
                    if visiblePlaces.isEmpty {
                        Text("No locations match your search.").guideFont(15).foregroundStyle(palette.secondary)
                            .frame(maxWidth: .infinity).padding(24)
                    } else if kind == nil || unmappedOnly {
                        LazyVStack(spacing: 10) {
                            ForEach(visiblePlaces) { place in
                                Button { open(place) } label: {
                                    PlaceRow(place: place, distance: nearby ? location.distanceLabel(to: place) : nil)
                                        .padding(.horizontal, 14).background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.line))
                                }.buttonStyle(.plain)
                            }
                        }.padding(.horizontal, 16).padding(.bottom, 20)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: cardWidth), spacing: 7)], spacing: 7) {
                            ForEach(visiblePlaces) { place in
                                Button { open(place) } label: {
                                    PlaceCard(place: place, subtitle: nearby ? location.distanceLabel(to: place) : nil)
                                }.buttonStyle(.plain)
                            }
                        }.padding(.horizontal, 16).padding(.bottom, 22)
                    }
                }.scrollDismissesKeyboard(.immediately)
                    .refreshable { await store.refreshCatalog(force: true) }
            }
        }.onChange(of: mapRequest) { _, _ in returnToMap() }
            .onChange(of: nearMeRequest, initial: true) { _, requested in
                guard requested else { return }
                nearMeRequest = false
                nearby = true; location.request()
            }
            .sheet(isPresented: $showFilters) { filterSheet.spotterEnvironment(store) }
    }
    private var filterSheet: some View {
        NavigationStack {
            Form {
                if kind == nil {
                    Picker("Category", selection: $filters.type) {
                        Text("All categories").tag(PlaceType?.none)
                        ForEach(PlaceType.allCases) { Text($0.displayName).tag(Optional($0)) }
                    }
                }
                Picker("Status", selection: $filters.status) {
                    ForEach(PlaceFilter.Status.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Picker("State or province", selection: $filters.region) {
                    Text("All states and provinces").tag("")
                    ForEach(Array(Set(store.places.filter { kind == nil || $0.browseTypes.contains(kind!) }.map(\.region))).sorted(), id: \.self) {
                        Text($0).tag($0)
                    }
                }
                Toggle("Saved places only", isOn: $filters.savedOnly)
                Section {
                    Text("\(visiblePlaces.count) matching locations").foregroundStyle(.secondary)
                    Button("Reset Filters") { filters = PlaceFilter() }
                }
            }.fixedListTitle("Filters", background: palette.paper)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showFilters = false } } }
        }
    }
}

struct PlaceRow: View {
    let place: Place
    var distance: String? = nil
    @EnvironmentObject private var store: SpotterStore
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            PlaceMapMarker(places: [place]).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
                Text(place.name).font(.headline).fixedSize(horizontal: false, vertical: true)
                Text(place.locality).font(.subheadline).foregroundStyle(.secondary)
                PlaceLabels(place: place)
                if let distance { Text(distance).font(.caption).foregroundStyle(.secondary) }
                if !store.visits(to: place).isEmpty { Label("Visited", systemImage: "checkmark.circle.fill").font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
            if let grade = place.reliability, place.status != "planned" { ReliabilityBadge(value: grade, compact: true) }
        }.padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

private struct MapGroup: Identifiable {
    let places: [Place]
    var id: String { places[0].id }
    // Drawn at the cluster anchor so markers keep their spacing; tapping fits every member.
    var coordinate: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: places[0].latitude!, longitude: places[0].longitude!)
    }
}

private func fittedRegion(_ places: [Place]) -> MKCoordinateRegion? {
    let mapped = places.filter(\.hasMapCoordinates)
    let lats = mapped.compactMap(\.latitude), lons = mapped.compactMap(\.longitude)
    guard let minLat = lats.min(), let maxLat = lats.max(), let minLon = lons.min(), let maxLon = lons.max() else { return nil }
    return MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: (minLat + maxLat) / 2, longitude: (minLon + maxLon) / 2),
        span: MKCoordinateSpan(latitudeDelta: max((maxLat - minLat) * 1.4, 0.02), longitudeDelta: max((maxLon - minLon) * 1.4, 0.02)))
}

struct PlacesMap: View {
    let places: [Place]
    let open: (Place) -> Void
    var closeUp = false
    var userLocation: CLLocation? = nil
    @EnvironmentObject private var store: SpotterStore
    @State private var position = MapCameraPosition.automatic
    @State private var latitudeSpan = 38.0
    @State private var longitudeSpan = 58.0
    @State private var selectedGroup: MapGroup?
    // Markers are selected through the map rather than buttons, so a pinch that starts on a marker
    // still zooms the map.
    @State private var selection: String?
    // Set once, so coming back from a place keeps the map where the person left it.
    @State private var placed = false
    private var groups: [MapGroup] {
        if closeUp { return places.filter(\.hasMapCoordinates).map { MapGroup(places: [$0]) } }
        return PlaceClustering.clusters(places, latitudeSpan: latitudeSpan, longitudeSpan: longitudeSpan).map(MapGroup.init)
    }
    var body: some View {
        Map(position: $position, selection: $selection) {
            if let userLocation {
                Annotation("Your approximate location", coordinate: userLocation.coordinate) {
                    Circle().fill(.blue).frame(width: 12, height: 12)
                        .overlay(Circle().stroke(.white, lineWidth: 2)).accessibilityLabel("Your location")
                }.annotationTitles(.hidden)
            }
            ForEach(groups) { group in
                Annotation(group.places.count == 1 ? group.places[0].guideName : "\(group.places.count) places", coordinate: group.coordinate) {
                    PlaceMapMarker(places: group.places)
                        .frame(width: 44, height: 44).contentShape(Circle()).allowsHitTesting(false)
                        .accessibilityLabel(group.places.count == 1 ? "Open \(group.places[0].name)" : "Zoom into \(group.places.count) places")
                        .accessibilityAddTraits(.isButton)
                }.tag(group.id).annotationTitles(.hidden)
            }
        }.mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
            .onAppear {
                guard !placed else { return }
                placed = true; position = initialPosition
            }
            .onChange(of: selection) { _, id in
                guard let id else { return }
                selection = nil
                if let group = groups.first(where: { $0.id == id }) { activate(group) }
            }
            .onChange(of: userLocation) { _, _ in position = initialPosition }
            // Follow search results instead of resetting to the whole map on each keystroke.
            .onChange(of: places.map(\.id)) { _, _ in
                guard userLocation == nil, !closeUp, !places.isEmpty else { return }
                withAnimation { position = initialPosition }
            }
            .onMapCameraChange(frequency: .onEnd) { context in
                latitudeSpan = context.region.span.latitudeDelta
                longitudeSpan = context.region.span.longitudeDelta
            }
            .sheet(item: $selectedGroup) { group in
                VStack(alignment: .leading, spacing: 16) {
                    SheetHeader(title: "Places here", close: { selectedGroup = nil })
                    ScrollView {
                        ForEach(group.places) { place in
                            Button { selectedGroup = nil; open(place) } label: { PlaceRow(place: place) }.buttonStyle(.plain)
                        }
                    }
                }.padding(24).spotterEnvironment(store)
                #if os(macOS)
                .frame(width: 400, height: 480)
                #endif
            }
    }
    private func activate(_ group: MapGroup) {
        if group.places.count == 1 { open(group.places[0]) }
        else if latitudeSpan < 0.005 || PlaceClustering.isColocated(group.places) {
            selectedGroup = group
        } else if let region = fittedRegion(group.places) {
            withAnimation { position = .region(region) }
        }
    }
    private var initialPosition: MapCameraPosition {
        if let userLocation {
            return .region(MKCoordinateRegion(center: userLocation.coordinate,
                span: MKCoordinateSpan(latitudeDelta: 0.45, longitudeDelta: 0.45)))
        }
        if closeUp, let place = places.first, place.hasMapCoordinates {
            return .region(MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: place.latitude!, longitude: place.longitude!),
                span: MKCoordinateSpan(latitudeDelta: place.hasPreciseCoordinates ? 0.015 : 0.25, longitudeDelta: place.hasPreciseCoordinates ? 0.015 : 0.25)))
        }
        // Narrowed results fit to their pins; a continent-wide set keeps the familiar overview.
        if let region = fittedRegion(places), region.span.latitudeDelta < 30, region.span.longitudeDelta < 50 {
            return .region(region)
        }
        return .region(MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 40, longitude: -100),
            span: MKCoordinateSpan(latitudeDelta: 38, longitudeDelta: 58)))
    }
}
