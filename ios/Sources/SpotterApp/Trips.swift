import SwiftUI
import MapKit
#if SWIFT_PACKAGE
import SpotterCore
#endif

// MARK: - Private trips

extension Trip {
    /// Stops with a visit linked, for progress lines.
    func visitedCount(in visits: [Visit]) -> Int {
        let ids = Set(visits.map(\.id))
        return stops.filter { $0.visitID.map(ids.contains) ?? false }.count
    }
}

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
                        Label("Your Trips Start Here", systemImage: "point.topleft.down.to.point.bottomright.curvepath").font(.headline)
                        Text("Collect Rivian places, record your visits, and keep a recap of the journey.")
                            .foregroundStyle(.secondary)
                        Button("Create a Trip") { newTrip = true }.buttonStyle(.borderedProminent)
                            .disabled(!store.tripsAvailable)
                    }.padding(.vertical, 16)
                } else {
                    ForEach(store.trips.sorted { $0.createdAt > $1.createdAt }) { trip in
                        NavigationLink(value: Route.trip(trip.id)) { TripSummaryRow(trip: trip) }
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
            TextField("Trip Name", text: $name)
            Button("Cancel", role: .cancel) { name = "" }
            Button("Create") {
                if store.performTrip({ _ = try $0.create(name: name) }) { name = "" }
                else { error = store.takeError() }
            }
        } message: { Text("Give your trip a name.") }
        .actionError($error)
    }
}

private struct TripSummaryRow: View {
    let trip: Trip
    @EnvironmentObject private var store: SpotterStore
    var body: some View {
        let visited = trip.visitedCount(in: store.visits)
        VStack(alignment: .leading, spacing: 6) {
            Text(trip.name).font(.headline)
            Text(trip.stops.isEmpty ? "No Stops Yet"
                 : "\(trip.stops.count) \(trip.stops.count == 1 ? "stop" : "stops") · \(visited) visited")
                .font(.subheadline).foregroundStyle(.secondary)
            if !trip.stops.isEmpty {
                ProgressView(value: Double(visited), total: Double(trip.stops.count)).tint(.visited)
                    .accessibilityHidden(true)
            }
        }.padding(.vertical, 5)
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
    @State private var renaming = false
    @State private var newName = ""
    #if os(iOS)
    @State private var editMode = EditMode.inactive
    #endif
    private var trip: Trip? { store.trips.first { $0.id == tripID } }
    private func visit(_ stop: TripStop) -> Visit? { store.visits.first { $0.id == stop.visitID } }
    var body: some View {
        Group {
            if let trip {
                List {
                    if !trip.stops.isEmpty {
                        Section {
                            let places = trip.stops.map { store.currentPlace($0.place) }
                            if places.contains(where: \.hasMapCoordinates) {
                                TripRouteMap(places: places, visited: trip.stops.map { visit($0) != nil })
                                    .frame(height: 210).listRowInsets(EdgeInsets())
                            }
                            progress(trip)
                        }
                    }
                    Section {
                        if trip.stops.isEmpty {
                            Text("Add places from the directory to start planning.").foregroundStyle(.secondary)
                        }
                        ForEach(Array(trip.stops.enumerated()), id: \.element.id) { index, stop in
                            stopRow(stop, number: index + 1)
                        }
                        .onMove { offsets, destination in
                            run { try $0.moveStops(in: tripID, fromOffsets: offsets, toOffset: destination) }
                        }
                        .onDelete { offsets in
                            for id in offsets.map({ trip.stops[$0].id }) {
                                run { try $0.removeStop(in: tripID, place: id) }
                            }
                        }
                        Button { adding = true } label: { Label("Add a Stop", systemImage: "plus") }
                    } header: { Text("Stops") } footer: {
                        if trip.stops.count > 1 { Text("Tap Edit to reorder stops. Swipe a stop for more options.") }
                    }
                    Section("Trip Recap") {
                        if !trip.stops.isEmpty { Text(recapStops(trip)).font(.subheadline) }
                        ShareLink(item: recap(trip)) { Label("Share Trip Recap", systemImage: "square.and.arrow.up") }
                        Text("The recap shares places and visit dates, not your private notes.").font(.caption).foregroundStyle(.secondary)
                    }
                }
                #if os(iOS)
                .onChange(of: trip.stops.isEmpty) { _, empty in if empty { editMode = .inactive } }
                #endif
                .fixedListTitle(trip.name, background: GuidePalette(scheme: scheme).paper)
                    .toolbar {
                        ToolbarItemGroup(placement: .primaryAction) {
                            #if os(iOS)
                            // Shown while editing even if the last stop goes, so there's always a way out.
                            if !trip.stops.isEmpty || editMode.isEditing { EditButton() }
                            #endif
                            Menu {
                                Button { newName = trip.name; renaming = true } label: { Label("Rename Trip", systemImage: "pencil") }
                                Button { adding = true } label: { Label("Add a Stop", systemImage: "plus") }
                                Divider()
                                Button(role: .destructive) { confirmDelete = true } label: { Label("Delete Trip", systemImage: "trash") }
                            } label: { Image(systemName: "ellipsis.circle") }.accessibilityLabel("Trip Options")
                        }
                    }
            } else { ContentUnavailableView("Trip Unavailable", systemImage: "map") }
        }
        #if os(iOS)
        // On the whole screen, so the toolbar's Edit button and the list share one edit mode.
        .environment(\.editMode, $editMode)
        #endif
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
        .alert("Rename Trip", isPresented: $renaming) {
            TextField("Trip Name", text: $newName)
            Button("Cancel", role: .cancel) {}
            Button("Save") { run { try $0.rename(id: tripID, to: newName) } }
        }
        .actionError($error)
    }

    private func progress(_ trip: Trip) -> some View {
        let visited = trip.stops.filter { visit($0) != nil }.count
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("\(visited) of \(trip.stops.count) Visited", systemImage: "checkmark.seal.fill")
                    .font(.subheadline.weight(.semibold)).labelStyle(SealLabelStyle())
                Spacer()
                if visited == trip.stops.count { Text("Complete").font(.caption.weight(.bold)).foregroundStyle(Color.visited) }
            }
            ProgressView(value: Double(visited), total: Double(trip.stops.count)).tint(.visited)
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
    }

    @ViewBuilder private func stopRow(_ stop: TripStop, number: Int) -> some View {
        let place = store.currentPlace(stop.place)
        let linked = visit(stop)
        let existing = linked == nil ? store.visits(to: place) : []
        TripStopRow(place: place, number: number, visit: linked,
                    logVisit: { checking = stop }, openReceipt: { if let linked { receipt = linked } })
            .swipeActions(edge: .trailing) {
                Button(role: .destructive) { run { try $0.removeStop(in: tripID, place: stop.id) } } label: { Label("Remove", systemImage: "trash") }
            }
            .swipeActions(edge: .leading) {
                if let linked { Button { editing = linked } label: { Label("Edit Visit", systemImage: "pencil") }.tint(.indigo) }
                else { Button { checking = stop } label: { Label("Log Visit", systemImage: "checkmark.seal") }.tint(.visited) }
            }
            .contextMenu {
                if let linked {
                    Button { editing = linked } label: { Label("Edit Visit", systemImage: "pencil") }
                    Button { receipt = linked } label: { Label("Show Receipt", systemImage: "ticket") }
                } else {
                    Button { checking = stop } label: { Label("Log Visit", systemImage: "checkmark.seal") }
                    if !existing.isEmpty {
                        Menu {
                            ForEach(existing) { visit in
                                Button(visit.visitedAt.formatted(date: .abbreviated, time: .omitted)) {
                                    run { try $0.attach(visit: visit.id, to: stop.id, in: tripID) }
                                }
                            }
                        } label: { Label("Link an Earlier Visit", systemImage: "link") }
                    }
                }
                Divider()
                Button(role: .destructive) { run { try $0.removeStop(in: tripID, place: stop.id) } } label: { Label("Remove From Trip", systemImage: "trash") }
            }
    }
    private func run(_ action: (TripStore) throws -> Void) {
        if !store.performTrip(action) { error = store.takeError() }
    }
    private func recap(_ trip: Trip) -> String {
        "\(trip.name)\n\(recapStops(trip))\n\nRivSpotter"
    }
    private func recapStops(_ trip: Trip) -> String {
        trip.stops.enumerated().map { index, stop in
            let suffix = visit(stop).map { " · Visited " + $0.visitedAt.formatted(date: .abbreviated, time: .omitted) } ?? ""
            return "\(index + 1). " + store.currentPlace(stop.place).guideName + suffix
        }.joined(separator: "\n")
    }
}

private struct SealLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) { configuration.icon.foregroundStyle(Color.visited); configuration.title }
    }
}

/// One stop: its number, name and street, then its visit or a Log Visit button. The name opens the
/// place; the trailing control works on its own, so neither tap triggers the other.
private struct TripStopRow: View {
    let place: Place
    let number: Int
    let visit: Visit?
    let logVisit: () -> Void
    let openReceipt: () -> Void
    @Environment(\.navigate) private var navigate
    #if os(iOS)
    @Environment(\.editMode) private var editMode
    private var isEditing: Bool { editMode?.wrappedValue.isEditing == true }
    #else
    private var isEditing: Bool { false }
    #endif
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(spacing: 12) {
            Button { navigate(.place(place.id)) } label: {
                HStack(spacing: 12) {
                    TripStopNumber(number: number, visited: visit != nil)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(place.guideName).font(.headline).foregroundStyle(.primary)
                        Text(place.cardSubtitle).font(.subheadline).foregroundStyle(.secondary)
                        if let visit {
                            Text("Visited \(visit.visitedAt.formatted(date: .abbreviated, time: .omitted))")
                                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityLabel("Stop \(number), \(place.guideName)\(visit == nil ? "" : ", visited")")
                .accessibilityHint("Opens the location")
            if !isEditing {
                if visit != nil {
                    Button(action: openReceipt) {
                        Image(systemName: "ticket").frame(minWidth: 44, minHeight: 44)
                    }.buttonStyle(.borderless).foregroundStyle(GuidePalette(scheme: scheme).accent)
                        .accessibilityLabel("Show receipt for \(place.guideName)")
                } else {
                    Button("Log Visit", action: logVisit).buttonStyle(.bordered).controlSize(.small)
                        .tint(GuidePalette(scheme: scheme).accent)
                        .accessibilityLabel("Log a visit to \(place.guideName)")
                }
            }
        }.padding(.vertical, 4)
    }
}

private struct TripStopNumber: View {
    let number: Int
    let visited: Bool
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var size = 28.0
    var body: some View {
        let accent = GuidePalette(scheme: scheme).accent
        ZStack {
            Circle().fill(visited ? Color.visited : accent.opacity(0.14))
            if visited { Image(systemName: "checkmark").font(.caption.weight(.bold)).foregroundStyle(.white) }
            else { Text("\(number)").font(.caption.weight(.bold).monospacedDigit()).foregroundStyle(accent) }
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// The trip's stops in order on a small, still map, joined by a straight line between pinned stops.
private struct TripRouteMap: View {
    let places: [Place]
    let visited: [Bool]
    var body: some View {
        let pinned = places.indices.filter { places[$0].hasMapCoordinates }
        let coordinates = pinned.map { CLLocationCoordinate2D(latitude: places[$0].latitude!, longitude: places[$0].longitude!) }
        Map(initialPosition: .automatic, interactionModes: []) {
            if coordinates.count > 1 {
                MapPolyline(coordinates: coordinates).stroke(Color.guide(0.5, 0.06, 155), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [6, 5]))
            }
            ForEach(pinned, id: \.self) { index in
                Annotation(places[index].guideName, coordinate: coordinates[pinned.firstIndex(of: index)!]) {
                    TripStopNumber(number: index + 1, visited: visited[index])
                        .overlay(Circle().stroke(.white, lineWidth: 2))
                }.annotationTitles(.hidden)
            }
        }
        .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
        .id(places.map(\.id))
        .accessibilityElement().accessibilityLabel("Map of \(pinned.count) trip stops")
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
            .searchable(text: $search, prompt: "Find a Location")
            .fixedListTitle("Add a Stop", background: GuidePalette(scheme: scheme).paper)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .actionError($error)
        }
        #if os(macOS)
        .frame(width: 440, height: 640)
        #endif
    }
}
