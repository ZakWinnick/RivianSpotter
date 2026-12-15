import SwiftUI
import MapKit
#if SWIFT_PACKAGE
import SpotterCore
#endif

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
