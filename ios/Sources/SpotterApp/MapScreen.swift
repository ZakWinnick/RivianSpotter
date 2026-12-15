import SwiftUI
import MapKit
#if SWIFT_PACKAGE
import SpotterCore
#endif

/// The Map tab: a full-screen map with floating search, type chips that double as the legend,
/// and Near Me. The list button swaps the map for a list of the same results.
struct MapScreen: View {
    let open: (Place) -> Void
    let mapRequest: Int
    /// Set from outside (a widget link) to turn Near Me on; cleared once it's on.
    @Binding var nearMeRequest: Bool
    @EnvironmentObject private var store: SpotterStore
    @EnvironmentObject private var location: LocationService
    @Environment(\.colorScheme) private var scheme
    @State private var search = ""
    @FocusState private var searchFocused: Bool
    @State private var showMap = true
    @State private var unmappedOnly = false
    @State private var filters = PlaceFilter()
    @State private var showFilters = false
    @State private var nearby = false
    private var palette: GuidePalette { .init(scheme: scheme) }

    private var places: [Place] {
        let matches = store.places.filter { $0.matches(search) && filters.matches($0, saved: store.isSaved($0)) }
        guard nearby, location.location != nil else { return matches }
        return location.nearestFirst(matches)
    }
    private var listPlaces: [Place] { unmappedOnly ? places.filter { !$0.hasMapCoordinates } : places }
    /// Status, state and Saved: the filters that live in the sheet. Type is on the chips.
    private var sheetFilterCount: Int { filters.activeCount - (filters.type == nil ? 0 : 1) }

    private func returnToMap() {
        searchFocused = false
        unmappedOnly = false
        showMap = true
    }
    private func toggleNearby() {
        if nearby { nearby = false; location.cancel() } else { nearby = true; location.request() }
    }

    var body: some View {
        let results = places
        Group {
            if showMap {
                ZStack(alignment: .top) {
                    PlacesMap(places: results, open: open, userLocation: nearby ? location.location : nil)
                        // Room for the floating search and chips, so fitting and centering use the open map.
                        .safeAreaPadding(.top, 104)
                        .ignoresSafeArea(edges: .top)
                    if results.isEmpty {
                        ContentUnavailableView("No Matching Locations", systemImage: "mappin.slash",
                                               description: Text("Try another search or clear your filters."))
                            .background(.regularMaterial).allowsHitTesting(false)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        controls(count: results.count, floating: true)
                        notices(results)
                    }.padding(.horizontal, 12).padding(.top, 6)
                }
                .overlay(alignment: .bottomTrailing) {
                    floatingButton(nearby ? "location.fill" : "location", label: location.requesting ? "Locating, tap to stop" : "Near Me",
                                   selected: nearby, action: toggleNearby)
                        .padding(.trailing, 12).padding(.bottom, 12)
                }
                .overlay(alignment: .bottomLeading) {
                    let unpinned = results.filter { !$0.hasMapCoordinates }.count
                    if unpinned > 0 {
                        Button { searchFocused = false; unmappedOnly = true; showMap = false } label: {
                            Text("\(unpinned) Without a Map Pin").font(.caption.weight(.semibold))
                                .padding(.horizontal, 12).frame(minHeight: 36).background(.regularMaterial, in: Capsule())
                        }.buttonStyle(.plain).padding(.leading, 12).padding(.bottom, 16)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    controls(count: listPlaces.count, floating: false).padding(.horizontal, 16)
                    if unmappedOnly {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Locations Without Map Pins").font(.headline)
                            Text("These listings don’t have verified coordinates yet. Published addresses and other details are still available.")
                                .font(.caption).foregroundStyle(palette.secondary)
                        }.padding(.horizontal, 16)
                    }
                    notices(results).padding(.horizontal, 16)
                    ScrollView {
                        if listPlaces.isEmpty {
                            Text("No locations match your search.").guideFont(15).foregroundStyle(palette.secondary)
                                .frame(maxWidth: .infinity).padding(24)
                        } else {
                            LazyVStack(spacing: 10) {
                                ForEach(listPlaces) { place in
                                    Button { open(place) } label: {
                                        PlaceRow(place: place, distance: nearby ? location.distanceLabel(to: place) : nil)
                                            .padding(.horizontal, 14).background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.line))
                                    }.buttonStyle(.plain)
                                }
                            }.padding(.horizontal, 16).padding(.bottom, 20)
                        }
                    }.scrollDismissesKeyboard(.immediately)
                        .refreshable { await store.refreshCatalog(force: true) }
                }.padding(.top, 6).background(palette.paper)
            }
        }
        .onChange(of: mapRequest) { _, _ in returnToMap() }
        .onChange(of: nearMeRequest, initial: true) { _, requested in
            guard requested else { return }
            nearMeRequest = false
            nearby = true; location.request()
        }
        .sheet(isPresented: $showFilters) { filterSheet.spotterEnvironment(store) }
    }

    /// Search, the list or map switch, and the type chips. Floating over the map, each control
    /// gets a material background so it reads against any map tiles.
    private func controls(count: Int, floating: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if unmappedOnly {
                    floatingButton("chevron.left", label: "Back to Map", selected: false, action: returnToMap)
                }
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(palette.secondary)
                    TextField("Find a Location", text: $search).textFieldStyle(.plain).submitLabel(.search)
                        .focused($searchFocused).onSubmit { searchFocused = false }
                        .accessibilityLabel("Search all locations")
                    if !search.isEmpty {
                        Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(palette.secondary) }
                            .buttonStyle(.plain).accessibilityLabel("Clear search")
                    }
                    Text("\(count)").font(.caption.weight(.semibold).monospacedDigit()).foregroundStyle(palette.secondary)
                        .accessibilityLabel("\(count) \(count == 1 ? "location" : "locations")")
                }
                .padding(.horizontal, 14).frame(minHeight: 46)
                .background(floating ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(palette.surface), in: Capsule())
                .overlay(Capsule().stroke(palette.line, lineWidth: floating ? 0 : 1))
                .shadow(color: .black.opacity(floating ? 0.12 : 0), radius: 8, y: 2)
                if !unmappedOnly {
                    floatingButton(showMap ? "list.bullet" : "map", label: showMap ? "Show List" : "Show Map", selected: false) {
                        if showMap { searchFocused = false; showMap = false } else { returnToMap() }
                    }
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(PlaceType.allCases) { type in
                        let on = filters.type == type
                        Button { filters.type = on ? nil : type } label: {
                            HStack(spacing: 5) {
                                Circle().fill(Color(hex: type.mapColorHex)).frame(width: 9, height: 9)
                                    .overlay(Circle().stroke(.white.opacity(on ? 0.9 : 0), lineWidth: 1.5))
                                Text(type.chipTitle)
                            }
                            .font(.footnote.weight(.semibold)).padding(.horizontal, 11).frame(minHeight: 34)
                            .foregroundStyle(on ? .white : palette.ink)
                            .background(on ? AnyShapeStyle(Color(hex: type.mapColorHex)) : (floating ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(palette.surface)), in: Capsule())
                        }.buttonStyle(.plain)
                            .accessibilityLabel(type.displayName).accessibilityAddTraits(on ? .isSelected : [])
                    }
                    Button { searchFocused = false; showFilters = true } label: {
                        Label(sheetFilterCount == 0 ? "Filters" : "Filters (\(sheetFilterCount))", systemImage: "line.3.horizontal.decrease")
                            .font(.footnote.weight(.semibold)).padding(.horizontal, 11).frame(minHeight: 34)
                            .foregroundStyle(sheetFilterCount > 0 ? palette.onAccent : palette.ink)
                            .background(sheetFilterCount > 0 ? AnyShapeStyle(palette.accent) : (floating ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(palette.surface)), in: Capsule())
                    }.buttonStyle(.plain).accessibilityLabel("More filters")
                }.padding(.vertical, 2)
            }.scrollClipDisabled()
        }
    }

    @ViewBuilder private func notices(_ results: [Place]) -> some View {
        let lines = [store.catalogBanner, nearby && location.location != nil && location.message == nil ? "Nearest first" : nil].compactMap { $0 }
        if !lines.isEmpty || (nearby && location.message != nil) {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(lines, id: \.self) { Text($0) }
                if nearby, let message = location.message {
                    Text(message)
                    HStack(spacing: 14) {
                        Button("Try Again") { location.request() }.buttonStyle(.plain)
                        #if os(iOS)
                        if location.needsSettings, let url = URL(string: UIApplication.openSettingsURLString) {
                            Link("Open Settings", destination: url)
                        }
                        #endif
                    }.fontWeight(.semibold).foregroundStyle(palette.accent)
                }
            }.font(.caption).foregroundStyle(palette.secondary)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(showMap ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(Color.clear), in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func floatingButton(_ symbol: String, label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body.weight(.semibold)).frame(width: 46, height: 46)
                .foregroundStyle(selected ? palette.onAccent : palette.ink)
                .background(selected ? AnyShapeStyle(palette.accent) : AnyShapeStyle(.regularMaterial), in: Circle())
                .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
        }.buttonStyle(.plain).accessibilityLabel(label).accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var filterSheet: some View {
        NavigationStack {
            Form {
                Picker("Status", selection: $filters.status) {
                    ForEach(PlaceFilter.Status.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Picker("State or Province", selection: $filters.region) {
                    Text("All States and Provinces").tag("")
                    ForEach(Array(Set(store.places.map(\.region))).sorted { RegionNames.name($0) < RegionNames.name($1) }, id: \.self) {
                        Text(RegionNames.name($0)).tag($0)
                    }
                }
                Toggle("Saved Places Only", isOn: $filters.savedOnly)
                Section {
                    Text("\(places.count) matching \(places.count == 1 ? "location" : "locations")").foregroundStyle(.secondary)
                    Button("Reset Filters") { filters = PlaceFilter() }
                }
            }.fixedListTitle("Filters", background: palette.paper)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showFilters = false } } }
        }.presentationDetents([.medium, .large])
    }
}

extension PlaceType {
    /// Short labels for the map's type chips.
    var chipTitle: String {
        switch self {
        case .ran: "RAN"
        case .waypoint: "Waypoints"
        case .space: "Spaces"
        case .demo: "Demo"
        case .service: "Service"
        case .outpost: "Outposts"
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
            // Fit once the map has its final size and safe area; fitting during the first layout
            // pass frames the wrong area on a full-screen map.
            .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
                guard !placed, size.width > 0, size.height > 0 else { return }
                placed = true
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(150))
                    position = initialPosition
                }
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
        // The lower 48 states. A fixed camera rather than a fitted region: MapKit fits regions
        // unpredictably under the floating controls' safe-area padding.
        var distance = 15_000_000.0
        #if DEBUG
        let tuned = UserDefaults.standard.double(forKey: "MapOverviewDistance"); if tuned > 0 { distance = tuned }
        #endif
        return .camera(MapCamera(centerCoordinate: CLLocationCoordinate2D(latitude: 38.5, longitude: -96.5), distance: distance))
    }
}
