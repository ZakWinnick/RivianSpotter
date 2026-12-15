import Foundation
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// The RAN charger status and charging curve feed, read with the website's checks.
final class RanPerformanceTests: XCTestCase {
    private func feed(_ json: String) -> RanPerformance? { RanPerformance.decode(Data(json.utf8)) }

    func testReadsStatusAndCurves() throws {
        let read = try XCTUnwrap(feed("""
        {"schemaVersion":1,"stations":{"US-RIV-L1":{"observedAt":"2026-12-15T13:08:27.638Z",
          "availability":{"working":5,"total":6,"reportedAt":null},
          "curves":[{"label":"R1 Gen 2 Max","points":[[5,191.7],[20,197.1],[80,77.6]],"minutes20To80":33,"vehicleCount":16}]}}}
        """))
        let station = try XCTUnwrap(read.stations["US-RIV-L1"])
        let availability = try XCTUnwrap(station.availability)
        XCTAssertEqual(availability.working, 5)
        XCTAssertEqual(availability.total, 6)
        XCTAssertTrue(availability.reportedAt == nil)
        XCTAssertEqual(availability.checkedAt, ISO8601DateFormatter().date(from: "2026-12-15T13:08:27Z")!.addingTimeInterval(0.638))
        XCTAssertEqual(station.curves.count, 1)
        XCTAssertEqual(station.curves[0].label, "R1 Gen 2 Max")
        XCTAssertEqual(station.curves[0].points.count, 3)
        XCTAssertEqual(station.curves[0].minutes20To80, 33)
        XCTAssertEqual(station.curves[0].vehicleCount, 16)
    }

    func testLeavesOutValuesTheWebsiteWouldNotShow() throws {
        let read = try XCTUnwrap(feed("""
        {"schemaVersion":1,"stations":{
          "A":{"availability":{"working":7,"total":6},"curves":[{"label":"Too few","points":[[10,100]]}]},
          "B":{"availability":{"working":0,"total":0},"curves":[{"label":"Out of range","points":[[10,100],[120,50]]},{"label":"Kept","points":[[10,100],[90,20]],"minutes20To80":0,"vehicleCount":-2}]},
          "C":{"availability":{"working":1.5,"total":2},"curves":"none"},
          "D":"not a station"}}
        """))
        XCTAssertTrue(read.stations["A"]?.availability == nil)
        XCTAssertEqual(read.stations["A"]?.curves.count, 0)
        XCTAssertTrue(read.stations["B"]?.availability == nil)
        XCTAssertEqual(read.stations["B"]?.curves.map(\.label), ["Kept"])
        XCTAssertTrue(read.stations["B"]?.curves.first?.minutes20To80 == nil)
        XCTAssertTrue(read.stations["B"]?.curves.first?.vehicleCount == nil)
        XCTAssertTrue(read.stations["C"]?.availability == nil)
        XCTAssertTrue(read.stations["D"] == nil)
    }

    func testRejectsOtherSchemas() {
        XCTAssertTrue(feed(#"{"schemaVersion":2,"stations":{}}"#) == nil)
        XCTAssertTrue(feed(#"{"schemaVersion":1,"stations":[]}"#) == nil)
        XCTAssertTrue(feed("not json") == nil)
    }

    func testCatalogRANPlacesCarryStationIDs() throws {
        let catalog = try Catalog.bundled()
        let ran = catalog.places.filter { $0.stationID != nil }
        XCTAssertGreaterThan(ran.count, 100)
        XCTAssertTrue(ran.allSatisfy { $0.types.contains(.ran) && $0.stationID!.hasPrefix("US-RIV-L") })
    }
}
