import XCTest
@testable import SpotterCore

final class TripStoreTests: XCTestCase {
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
    func testRejectsEmptyNameAndDuplicateStopWithoutChangingTrip() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = try TripStore(url: folder.appendingPathComponent("trips.json"))
        XCTAssertThrowsError(try store.create(name: "  \n"))
        let trip = try store.create(name: "Trip")
        let place = try XCTUnwrap(Catalog.bundled().places.first)
        try store.add(place: place, to: trip)
        XCTAssertThrowsError(try store.add(place: place, to: trip))
        XCTAssertEqual(store.trips.first?.stops.count, 1)
        XCTAssertThrowsError(try store.moveStop(in: trip, from: 0, to: 2))
        XCTAssertEqual(try TripStore(url: folder.appendingPathComponent("trips.json")).trips.first?.stops.count, 1)
    }
}
