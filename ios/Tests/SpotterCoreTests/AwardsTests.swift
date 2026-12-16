import Foundation
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// The shared award cases, which the website's tests run too.
final class AwardsTests: XCTestCase {
    private struct Cases: Decodable {
        struct Definitions: Decodable { let schemaVersion: Int; let awards: [AwardDefinition] }
        struct Place: Decodable { let id: String; let aliases: [String]; let types: [String]; let status: String }
        struct Visit: Decodable { let id: String?; let placeId: String; let type: String; let region: String; let visitedAt: Double }
        struct Stop: Decodable { let placeId: String; let visitID: String?; let visitDate: String? }
        struct Trip: Decodable { let stops: [Stop] }
        struct Expected: Decodable { let id: String; let earnedAt: String }
        struct Case: Decodable { let name: String; let visits: [Visit]; let trips: [Trip]; let expected: [Expected] }
        let definitions: Definitions
        let catalog: [Place]
        let cases: [Case]
    }
    private func shared() throws -> Cases {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/award-cases.json")
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
    }

    func testSharedCases() throws {
        let file = try shared()
        let iso = ISO8601DateFormatter()
        let catalog = file.catalog.map { Awards.CatalogFact(id: $0.id, aliases: $0.aliases, types: $0.types, status: $0.status) }
        for item in file.cases {
            let visits = item.visits.map {
                Awards.VisitFact(id: $0.id, placeID: $0.placeId, type: $0.type, region: $0.region, visitedAt: Date(timeIntervalSince1970: $0.visitedAt / 1000))
            }
            let trips = item.trips.map { $0.stops.map { Awards.StopFact(placeID: $0.placeId, visitID: $0.visitID, visitDate: $0.visitDate) } }
            let got = Awards.earned(file.definitions.awards, visits: visits, trips: trips, catalog: catalog)
            let want = item.expected.map { EarnedAward(id: $0.id, earnedAt: iso.date(from: $0.earnedAt)!) }
            if got != want { print("Case: \(item.name)\n  got  \(got.map { "\($0.id) \(iso.string(from: $0.earnedAt))" })") }
            XCTAssertEqual(got, want)
        }
    }

    func testBundledDefinitionsMatchTheSharedCases() throws {
        XCTAssertEqual(try Awards.bundled(), try shared().definitions.awards)
        let ids = try Awards.bundled().map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    func testTheAppsJournalAndTripsEarnAwards() throws {
        let catalog = try Catalog.bundled().places
        let space = try XCTUnwrap(catalog.first { $0.types.contains(.space) && $0.status == "open" })
        var journal = Journal()
        let visit = Visit(id: UUID(), place: space, type: .space, visitedAt: Date(timeIntervalSince1970: 1_765_000_000), note: "")
        journal.visits = [visit]
        let earned = Awards.earned(try Awards.bundled(), journal: journal, trips: [], catalog: catalog)
        XCTAssertEqual(earned.map(\.id), ["first-stop", "space-first"])
        XCTAssertEqual(earned.first?.earnedAt, visit.visitedAt)
    }
}
