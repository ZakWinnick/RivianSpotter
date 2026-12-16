import XCTest
@testable import SpotterCore

final class TripStoreTests: XCTestCase {
    func testDeletingTripPersistsWithoutChangingOtherTripsOrJournalVisits() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let tripsURL = folder.appendingPathComponent("trips.json")
        let journalURL = folder.appendingPathComponent("journal.json")
        let place = try XCTUnwrap(Catalog.bundled().places.first)
        let type = try XCTUnwrap(place.types.first)
        let journal = try JournalRepository(fileURL: journalURL)
        let visit = try journal.checkIn(at: place, type: type, date: Date(), note: "A private memory")
        let store = try TripStore(url: tripsURL)
        let removed = try store.create(name: "Remove this trip")
        let retained = try store.create(name: "Keep this trip")
        try store.add(place: place, to: removed)
        try store.attach(visit: visit.id, to: place.id, in: removed)
        try store.add(place: place, to: retained)
        try store.attach(visit: visit.id, to: place.id, in: retained)

        try store.delete(id: removed)

        let reopened = try TripStore(url: tripsURL)
        XCTAssertEqual(reopened.trips.map(\.id), [retained])
        XCTAssertEqual(reopened.trips.first?.stops.first?.visitID, visit.id)
        let reopenedJournal = try JournalRepository(fileURL: journalURL)
        XCTAssertEqual(reopenedJournal.journal.visits.first?.id, visit.id)
        XCTAssertEqual(reopenedJournal.journal.visits.first?.note, "A private memory")
        XCTAssertThrowsError(try store.delete(id: removed))
        XCTAssertEqual(try TripStore(url: tripsURL).trips.map(\.id), [retained])
    }
    func testFailedDeletionKeepsTripInMemoryAndOriginalArchive() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("trips.json")
        let backup = folder.appendingPathComponent("original.json")
        let store = try TripStore(url: url)
        let trip = try store.create(name: "Keep on error")
        try FileManager.default.moveItem(at: url, to: backup)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)

        XCTAssertThrowsError(try store.delete(id: trip))
        XCTAssertEqual(store.trips.map(\.id), [trip])
        XCTAssertEqual(try TripStore(url: backup).trips.map(\.id), [trip])
    }
    func testTripPersistsOrderedStopsAndVisitLinkAcrossReload() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("trips.json")
        let places = try Catalog.bundled().places
        let store = try TripStore(url: url)
        let id = try store.create(name: "  Coast trip  ")
        try store.add(place: places[0], to: id)
        try store.add(place: places[1], to: id)
        try store.moveStop(in: id, from: 1, to: 0)
        let visit = UUID()
        try store.attach(visit: visit, to: places[1].id, in: id)
        let restored = try TripStore(url: url).trips[0]
        XCTAssertEqual(restored.name, "Coast trip")
        XCTAssertEqual(restored.stops.map(\.place.id), [places[1].id, places[0].id])
        XCTAssertEqual(restored.stops[0].visitID, visit)
    }
    func testUnreadableFileIsNotOverwritten() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let bytes = Data("not a trip file".utf8)
        try bytes.write(to: url)
        XCTAssertThrowsError(try TripStore(url: url))
        XCTAssertEqual(try Data(contentsOf: url), bytes)
    }
    func testRejectsEmptyNameAndBadMovesButAllowsRepeatStops() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = try TripStore(url: folder.appendingPathComponent("trips.json"))
        XCTAssertThrowsError(try store.create(name: "  \n"))
        let trip = try store.create(name: "Trip")
        let place = try XCTUnwrap(Catalog.bundled().places.first)
        try store.add(place: place, to: trip)
        // The same place can be a stop twice (down and back), each with its own ID.
        try store.add(place: place, to: trip)
        XCTAssertEqual(store.trips.first?.stops.count, 2)
        XCTAssertEqual(Set(store.trips.first?.stops.map(\.id) ?? []).count, 2)
        XCTAssertThrowsError(try store.moveStop(in: trip, from: 0, to: 2))
        XCTAssertEqual(try TripStore(url: folder.appendingPathComponent("trips.json")).trips.first?.stops.count, 2)
    }
    func testMoveStopsMatchesListReorderingAndRenamePersists() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("trips.json")
        let store = try TripStore(url: url)
        let trip = try store.create(name: "Coast")
        let places = Array(try Catalog.bundled().places.prefix(4))
        for place in places { try store.add(place: place, to: trip) }
        // Stops have their own IDs now; capture them in the order added.
        let ids = store.trips[0].stops.map(\.id)
        XCTAssertEqual(store.trips[0].stops.map(\.place.id), places.map(\.id))
        // Drag the first stop to the end: SwiftUI reports destination == count.
        try store.moveStops(in: trip, fromOffsets: IndexSet(integer: 0), toOffset: 4)
        XCTAssertEqual(store.trips[0].stops.map(\.id), [ids[1], ids[2], ids[3], ids[0]])
        // Drag the last stop to the top.
        try store.moveStops(in: trip, fromOffsets: IndexSet(integer: 3), toOffset: 0)
        XCTAssertEqual(store.trips[0].stops.map(\.id), ids)
        // Move two stops together, keeping their order.
        try store.moveStops(in: trip, fromOffsets: IndexSet([0, 2]), toOffset: 4)
        XCTAssertEqual(store.trips[0].stops.map(\.id), [ids[1], ids[3], ids[0], ids[2]])
        XCTAssertThrowsError(try store.moveStops(in: trip, fromOffsets: IndexSet(integer: 9), toOffset: 0))
        XCTAssertThrowsError(try store.moveStops(in: trip, fromOffsets: IndexSet(integer: 0), toOffset: 5))
        try store.rename(id: trip, to: "  Highway 1  ")
        XCTAssertThrowsError(try store.rename(id: trip, to: " "))
        let reopened = try TripStore(url: url).trips[0]
        XCTAssertEqual(reopened.name, "Highway 1")
        XCTAssertEqual(reopened.stops.map(\.id), [ids[1], ids[3], ids[0], ids[2]])
    }
}
