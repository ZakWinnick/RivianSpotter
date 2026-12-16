import Foundation
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// Trips kept in the journal: the move from trips.json, sync between two devices through a
/// stand-in for the account service, the website's extra stop fields, and upload batching.
final class TripSyncTests: XCTestCase {
    private var directory: URL!
    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: directory) }

    private func storage(_ name: String) throws -> CloudJournalStorage {
        try CloudJournalStorage(url: directory.appendingPathComponent("\(name).sqlite"), cloudEnabled: false)
    }
    private func places(_ count: Int) throws -> [Place] { Array(try Catalog.bundled().places.prefix(count)) }

    func testTripsMoveFromTheOldFileOnceAndDeletionsStick() throws {
        let fileURL = directory.appendingPathComponent("trips.json")
        let old = try TripStore(url: fileURL)
        let kept = try old.create(name: "Coast Run")
        let gone = try old.create(name: "Skip This")
        let stops = try places(2)
        for place in stops { try old.add(place: place, to: kept) }

        let journal = try storage("phone")
        XCTAssertEqual(try journal.migrateTrips(from: fileURL), .migrated)
        let store = try TripStore(persistence: journal)
        XCTAssertEqual(Set(store.trips.map(\.id)), [kept, gone])
        XCTAssertEqual(store.trips.first { $0.id == kept }?.stops.map(\.place.id), stops.map(\.id))
        // Trip items are not reported as unreadable visits.
        _ = try journal.load()
        XCTAssertEqual(journal.unreadableRecordCount, 0)

        try store.delete(id: gone)
        XCTAssertEqual(try journal.migrateTrips(from: fileURL), .migrated)
        XCTAssertEqual(try TripStore(persistence: journal).trips.map(\.id), [kept])
        XCTAssertEqual(try journal.migrateTrips(from: directory.appendingPathComponent("none.json")), .noLegacyFile)
    }

    func testTripsSyncBetweenDevicesThroughTheAccount() throws {
        var server: [String: SyncChange] = [:]
        func sync(_ storage: CloudJournalStorage) throws {
            for change in try storage.syncChanges() where server[change.key].map({ change.isNewer(than: $0) }) ?? true {
                server[change.key] = change
            }
            try storage.merge(remote: Array(server.values))
        }
        let phone = try storage("phone"), pad = try storage("pad")
        let phoneTrips = try TripStore(persistence: phone)
        let trip = try phoneTrips.create(name: "Tahoe Weekend")
        let stops = try places(3)
        for place in stops { try phoneTrips.add(place: place, to: trip) }
        XCTAssertTrue(try phone.syncChanges().contains { $0.key == "trip:\(trip.uuidString)" })

        try sync(phone); try sync(pad)
        let padTrips = try TripStore(persistence: pad)
        XCTAssertEqual(padTrips.trips.first?.name, "Tahoe Weekend")
        XCTAssertEqual(padTrips.trips.first?.stops.map(\.place.id), stops.map(\.id))

        // A rename on the iPad and a deletion on the phone: the later change wins everywhere.
        Thread.sleep(forTimeInterval: 0.005)
        try padTrips.rename(id: trip, to: "Tahoe Long Weekend")
        try sync(pad); try sync(phone)
        try phoneTrips.reload()
        XCTAssertEqual(phoneTrips.trips.first?.name, "Tahoe Long Weekend")
        Thread.sleep(forTimeInterval: 0.005)
        try phoneTrips.delete(id: trip)
        try sync(phone); try sync(pad)
        try padTrips.reload()
        XCTAssertTrue(padTrips.trips.isEmpty)
    }

    func testWebsiteStopFieldsSurviveAnEditInTheApp() throws {
        let place = try XCTUnwrap(try places(1).first)
        let placeJSON = try XCTUnwrap(String(data: JSONEncoder().encode(place), encoding: .utf8))
        let id = UUID()
        // As the website writes it: a note and a visit day on the stop, createdAt in Apple's epoch.
        let payload = #"{"id":"\#(id.uuidString)","name":"From the Web","createdAt":787000000,"stops":[{"place":\#(placeJSON),"note":"Coffee here","visitDate":"2026-12-01"}]}"#
        let journal = try storage("phone")
        try journal.merge(remote: [SyncChange(key: "trip:\(id.uuidString)", revision: "WEB-REVISION-1",
                                              updatedAt: SyncChange.earliest + 1, deleted: false, payload: payload)])
        let store = try TripStore(persistence: journal)
        XCTAssertEqual(store.trips.first?.stops.first?.note, "Coffee here")
        try store.rename(id: id, to: "From the Web, Edited")
        let reread = try TripStore(persistence: journal).trips.first
        XCTAssertEqual(reread?.name, "From the Web, Edited")
        XCTAssertEqual(reread?.stops.first?.note, "Coffee here")
        XCTAssertEqual(reread?.stops.first?.visitDate, "2026-12-01")
    }

    func testTripsStopAtFiftyStopsAndFitOneSyncedItem() throws {
        let store = try TripStore(persistence: try storage("phone"))
        let trip = try store.create(name: "Everything")
        let all = try Catalog.bundled().places
        // The largest places, so the size check covers the worst case.
        let biggest = all.sorted { (try? JSONEncoder().encode($0).count) ?? 0 > (try? JSONEncoder().encode($1).count) ?? 0 }
        var added = 0
        for place in biggest where added < Trip.maxStops {
            try store.add(place: place, to: trip); added += 1
        }
        XCTAssertEqual(added, Trip.maxStops)
        XCTAssertThrowsError(try store.add(place: biggest[biggest.count - 1], to: trip))
        let change = try XCTUnwrap(try (store.trips.first).map { trip in
            SyncChange(key: "trip:\(trip.id.uuidString)", revision: "R", updatedAt: SyncChange.earliest, deleted: false,
                       payload: String(data: try JSONEncoder().encode(trip), encoding: .utf8))
        })
        XCTAssertTrue(change.fitsService)
    }

    func testUploadsSplitBySizeAndCount() {
        func change(_ i: Int, bytes: Int) -> SyncChange {
            SyncChange(key: "visit:\(i)", revision: "R", updatedAt: SyncChange.earliest, deleted: false, payload: String(repeating: "x", count: bytes))
        }
        let small = (0..<1200).map { change($0, bytes: 100) }
        XCTAssertEqual(SyncChange.batches(small).map(\.count), [500, 500, 200])
        let large = (0..<6).map { change($0, bytes: 250_000) }
        let batches = SyncChange.batches(large)
        XCTAssertEqual(batches.map(\.count), [3, 3])
        XCTAssertEqual(batches.flatMap { $0 }.map(\.key), large.map(\.key))
        // Quotes and slashes are escaped in the request, nearly doubling their size: measured, not guessed.
        let escaped = (0..<6).map { i in
            SyncChange(key: "trip:\(i)", revision: "R", updatedAt: SyncChange.earliest, deleted: false,
                       payload: String(repeating: #"/""#, count: 100_000))
        }
        for batch in SyncChange.batches(escaped) {
            let body = try? JSONEncoder().encode(["changes": batch])
            XCTAssertTrue((body?.count ?? .max) < 1_048_576)
        }
        XCTAssertEqual(SyncChange.batches([]).count, 0)
        XCTAssertFalse(change(0, bytes: 17_000).fitsService)
        XCTAssertTrue(SyncChange(key: "trip:x", revision: "R", updatedAt: 0, deleted: false, payload: String(repeating: "x", count: 200_000)).fitsService)
    }

    func testATripCanStopAtTheSamePlaceTwice() throws {
        let phone = try TripStore(persistence: try storage("phone"))
        let trip = try phone.create(name: "LA and Back")
        let three = try places(3)
        let nella = three[0], willow = three[1], la = three[2]
        for place in [nella, willow, la, willow, nella] { try phone.add(place: place, to: trip) }
        var stops = try XCTUnwrap(phone.trips.first).stops
        XCTAssertEqual(stops.map(\.place.id), [nella, willow, la, willow, nella].map(\.id))
        XCTAssertEqual(Set(stops.map(\.id)).count, 5)
        // A visit and a removal touch only the stop they name.
        let visit = UUID()
        try phone.attach(visit: visit, to: stops[4].id, in: trip)
        try phone.removeStop(in: trip, place: stops[1].id)
        stops = try XCTUnwrap(phone.trips.first).stops
        XCTAssertEqual(stops.map(\.place.id), [nella, la, willow, nella].map(\.id))
        XCTAssertEqual(stops.map(\.visitID), [nil, nil, nil, visit])
        // The stop IDs survive encoding, as the account and the website carry them.
        let decoded = try JSONDecoder().decode(Trip.self, from: try JSONEncoder().encode(try XCTUnwrap(phone.trips.first)))
        XCTAssertEqual(decoded.stops.map(\.id), stops.map(\.id))
        // A stop saved before stop IDs (none in the JSON) still goes by its place.
        let old = try JSONDecoder().decode(TripStop.self, from: try JSONEncoder().encode(TripStop(place: nella, visitID: nil)))
        XCTAssertEqual(old.id, nella.id)
        // The website names a stop's ID "id"; the app reads and writes it under that name.
        let web = try JSONEncoder().encode(TripStop(stopID: "web-a", place: nella, visitID: nil))
        let fields = try XCTUnwrap(JSONSerialization.jsonObject(with: web) as? [String: Any])
        XCTAssertEqual(fields["id"] as? String, "web-a")
        XCTAssertEqual(try JSONDecoder().decode(TripStop.self, from: web).id, "web-a")
    }
}
