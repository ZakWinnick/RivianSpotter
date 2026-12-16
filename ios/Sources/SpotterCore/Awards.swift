import Foundation

/// Milestone awards worked out from the journal. The definitions (awards.json) and the rules here
/// match the website's js/awards.js, and both pass the same shared cases (award-cases.json).
public struct AwardDefinition: Codable, Equatable, Identifiable, Sendable {
    public struct Rule: Codable, Equatable, Sendable {
        public enum Kind: String, Codable, Sendable { case places, type, allOfType, regions, trip }
        public let kind: Kind
        public let count: Int?
        public let type: String?
        public let minStops: Int?
    }
    public let id: String
    public let name: String
    public let detail: String
    /// An SF Symbol name.
    public let symbol: String
    public let rule: Rule
}

public struct EarnedAward: Codable, Equatable, Sendable {
    public let id: String
    public let earnedAt: Date
    public init(id: String, earnedAt: Date) { self.id = id; self.earnedAt = earnedAt }
}

public enum Awards {
    private struct File: Decodable { let schemaVersion: Int; let awards: [AwardDefinition] }

    public static func definitions(from data: Data) throws -> [AwardDefinition] {
        let file = try JSONDecoder().decode(File.self, from: data)
        guard file.schemaVersion == 1 else { throw CocoaError(.coderReadCorrupt) }
        return file.awards
    }

    public static func bundled() throws -> [AwardDefinition] {
        #if SWIFT_PACKAGE
        let bundle = Bundle.module
        #else
        let bundle = Bundle.main
        #endif
        guard let url = bundle.url(forResource: "awards", withExtension: "json") else { throw CocoaError(.fileNoSuchFile) }
        return try definitions(from: Data(contentsOf: url))
    }

    /// What the rules read from a visit, so the app's journal and the shared test cases use one path.
    public struct VisitFact: Sendable {
        public let id: String?
        public let placeID: String
        public let type: String
        public let region: String
        public let visitedAt: Date
        public init(id: String?, placeID: String, type: String, region: String, visitedAt: Date) {
            self.id = id; self.placeID = placeID; self.type = type; self.region = region; self.visitedAt = visitedAt
        }
    }
    public struct StopFact: Sendable {
        public let placeID: String
        public let visitID: String?
        /// A day as "YYYY-MM-DD", set on the website.
        public let visitDate: String?
        public init(placeID: String, visitID: String?, visitDate: String?) {
            self.placeID = placeID; self.visitID = visitID; self.visitDate = visitDate
        }
    }
    public struct CatalogFact: Sendable {
        public let id: String
        public let aliases: [String]
        public let types: [String]
        public let status: String
        public init(id: String, aliases: [String], types: [String], status: String) {
            self.id = id; self.aliases = aliases; self.types = types; self.status = status
        }
    }

    /// The awards earned, in definition order, each dated by the visit that completed it.
    public static func earned(_ definitions: [AwardDefinition], visits: [VisitFact], trips: [[StopFact]],
                              catalog: [CatalogFact]) -> [EarnedAward] {
        // Old place IDs count as the place they now belong to.
        var canonical: [String: String] = [:]
        for place in catalog {
            canonical[place.id] = place.id
            for alias in place.aliases where canonical[alias] == nil { canonical[alias] = place.id }
        }
        let id = { (raw: String) in canonical[raw] ?? raw }
        let ordered = visits.sorted { $0.visitedAt < $1.visitedAt }
        // The date on which the nth distinct key appears.
        func nth<Key: Hashable>(_ n: Int, _ facts: [VisitFact], key: (VisitFact) -> Key) -> Date? {
            guard n > 0 else { return nil }
            var seen = Set<Key>()
            for fact in facts where seen.insert(key(fact)).inserted {
                if seen.count == n { return fact.visitedAt }
            }
            return nil
        }
        var firstVisit: [String: Date] = [:]
        for fact in ordered where firstVisit[id(fact.placeID)] == nil { firstVisit[id(fact.placeID)] = fact.visitedAt }
        var visitDates: [String: Date] = [:]
        for fact in visits { if let visitID = fact.id { visitDates[visitID.uppercased()] = fact.visitedAt } }
        let dayFormat = DateFormatter()
        dayFormat.locale = Locale(identifier: "en_US_POSIX"); dayFormat.timeZone = TimeZone(identifier: "UTC")
        dayFormat.dateFormat = "yyyy-MM-dd"

        var result: [EarnedAward] = []
        for definition in definitions {
            let rule = definition.rule
            var date: Date?
            switch rule.kind {
            case .places:
                date = nth(rule.count ?? 0, ordered) { id($0.placeID) }
            case .type:
                date = nth(rule.count ?? 0, ordered.filter { $0.type == rule.type }) { id($0.placeID) }
            case .regions:
                date = nth(rule.count ?? 0, ordered) { $0.region }
            case .allOfType:
                let targets = catalog.filter { $0.status == "open" && $0.types.contains(rule.type ?? "") }.map(\.id)
                if !targets.isEmpty {
                    let dates = targets.map { firstVisit[$0] }
                    if dates.allSatisfy({ $0 != nil }) { date = dates.compactMap { $0 }.max() }
                }
            case .trip:
                let complete = trips.filter { $0.count >= (rule.minStops ?? 1) }.compactMap { stops -> Date? in
                    let dates = stops.map { stop -> Date? in
                        if let visitID = stop.visitID, let date = visitDates[visitID.uppercased()] { return date }
                        // A day without a time counts at noon UTC, so it shows as that day everywhere in the Americas and Europe.
                        if let day = stop.visitDate { return dayFormat.date(from: day)?.addingTimeInterval(12 * 3600) }
                        return nil
                    }
                    return dates.allSatisfy { $0 != nil } ? dates.compactMap { $0 }.max() : nil
                }
                date = complete.min()
            }
            if let date {
                // Whole seconds, as the website and the shared cases compare them.
                result.append(EarnedAward(id: definition.id, earnedAt: Date(timeIntervalSince1970: (date.timeIntervalSince1970).rounded(.down))))
            }
        }
        return result
    }
}

public extension Awards {
    /// The facts for the app's journal and trips.
    static func earned(_ definitions: [AwardDefinition], journal: Journal, trips: [Trip], catalog: [Place]) -> [EarnedAward] {
        let visits = journal.visits.map {
            VisitFact(id: $0.id.uuidString, placeID: $0.place.id, type: $0.type.rawValue, region: $0.place.region, visitedAt: $0.visitedAt)
        }
        let stops = trips.map { trip in
            trip.stops.map { StopFact(placeID: $0.place.id, visitID: $0.visitID?.uuidString, visitDate: $0.visitDate) }
        }
        let places = catalog.map { CatalogFact(id: $0.id, aliases: $0.aliases, types: $0.types.map(\.rawValue), status: $0.status) }
        return earned(definitions, visits: visits, trips: stops, catalog: places)
    }
}
