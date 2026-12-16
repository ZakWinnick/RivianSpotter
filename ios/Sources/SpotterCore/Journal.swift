import Foundation

public struct Visit: Codable, Identifiable, Equatable, Sendable {
    public let id: UUID
    // Retain the place as it was when visited, even if the public listing disappears.
    public let place: Place
    public let type: PlaceType
    public var visitedAt: Date
    public var note: String
    /// Left off the public page when true. Optional, so earlier journals and exports still decode.
    public var hideFromPage: Bool? = nil
}

public struct Journal: Codable, Equatable, Sendable {
    public var schemaVersion = 1
    public var visits: [Visit] = []
    public var savedPlaces: [Place] = []
    /// The person's chosen home location. Optional so earlier journals and exports still decode.
    public var baseCamp: Place? = nil
    public init() {}
    public var uniquePlaceCount: Int { Set(visits.map { $0.place.id }).count }
    public func count(for type: PlaceType) -> Int {
        Set(visits.filter { $0.type == type }.map { $0.place.id }).count
    }
}

public extension Journal {
    /// Visits to a place, newest first. Matches by ID or alias in either direction, so visits still
    /// count after a listing is renumbered.
    func visits(to place: Place) -> [Visit] {
        let ids = Set([place.id] + place.aliases)
        return visits.filter { !ids.isDisjoint(with: [$0.place.id] + $0.place.aliases) }
            .sorted { $0.visitedAt > $1.visitedAt }
    }
}

public enum JournalError: LocalizedError {
    case futureDate, invalidType, noteTooLong, unreadable, unknownVisit
    public var errorDescription: String? {
        switch self {
        case .futureDate: "Choose today or a past visit date."
        case .invalidType: "Choose one of this place’s location types."
        case .noteTooLong: "Keep your note under 4,000 characters."
        case .unreadable: "Your visit file could not be read. It has been left untouched. Restore a backup before recording new visits."
        case .unknownVisit: "This visit could not be found."
        }
    }
}

public protocol JournalStorage: AnyObject {
    var url: URL { get }
    func load() throws -> Journal
    func save(_ next: Journal, replacing previous: Journal) throws
    /// Records kept in storage but left out of the last load because they could not be read.
    var unreadableRecordCount: Int { get }
}

public extension JournalStorage {
    var unreadableRecordCount: Int { 0 }
}

public final class JSONJournalStorage: JournalStorage {
    public let url: URL
    public init(url: URL) { self.url = url }
    public func load() throws -> Journal {
        guard FileManager.default.fileExists(atPath: url.path) else { return Journal() }
        do {
            let decoded = try JSONDecoder().decode(Journal.self, from: Data(contentsOf: url))
            guard decoded.schemaVersion == 1,
                  Set(decoded.visits.map(\.id)).count == decoded.visits.count,
                  Set(decoded.savedPlaces.map(\.id)).count == decoded.savedPlaces.count,
                  decoded.visits.allSatisfy({ $0.place.types.contains($0.type) }) else { throw JournalError.unreadable }
            return decoded
        } catch { throw JournalError.unreadable }
    }
    public func save(_ next: Journal, replacing previous: Journal) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(next)
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
}

// Failed writes never appear as successful check-ins. Reload before each mutation
// so an imported change is included even if the screen has not refreshed yet.
public final class JournalRepository {
    public private(set) var journal: Journal
    private let storage: JournalStorage
    public var fileURL: URL { storage.url }
    public var unreadableRecordCount: Int { storage.unreadableRecordCount }
    public convenience init(fileURL: URL) throws { try self.init(storage: JSONJournalStorage(url: fileURL)) }
    public init(storage: JournalStorage) throws {
        self.storage = storage
        journal = try storage.load()
    }
    public func reload() throws { journal = try storage.load() }
    @discardableResult
    public func checkIn(at place: Place, type: PlaceType, date: Date, note: String, now: Date = Date()) throws -> Visit {
        try validate(type: type, place: place, date: date, note: note, now: now)
        let visit = Visit(id: UUID(), place: place, type: type, visitedAt: date,
                          note: note.trimmingCharacters(in: .whitespacesAndNewlines))
        try reload()
        var next = journal
        next.visits.append(visit)
        try commit(next)
        return visit
    }
    public func update(_ visit: Visit, date: Date, note: String, shownOnPage: Bool? = nil, now: Date = Date()) throws {
        try validate(type: visit.type, place: visit.place, date: date, note: note, now: now)
        try reload()
        guard let index = journal.visits.firstIndex(where: { $0.id == visit.id }) else { throw JournalError.unknownVisit }
        var next = journal
        next.visits[index].visitedAt = date
        next.visits[index].note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        // Stored only when hidden, so a visit that was never changed keeps the same record.
        if let shownOnPage { next.visits[index].hideFromPage = shownOnPage ? nil : true }
        try commit(next)
    }
    public func delete(_ visit: Visit) throws {
        try reload()
        var next = journal
        next.visits.removeAll { $0.id == visit.id }
        try commit(next)
    }
    public func toggleSaved(_ place: Place) throws {
        try reload()
        var next = journal
        let identities = Set([place.id] + place.aliases)
        if next.savedPlaces.contains(where: { identities.contains($0.id) }) {
            next.savedPlaces.removeAll { identities.contains($0.id) }
        } else { next.savedPlaces.append(place) }
        try commit(next)
    }
    /// Choose a Base Camp, or pass nil to clear it. Only one place can be Base Camp.
    public func setBaseCamp(_ place: Place?) throws {
        try reload()
        var next = journal
        next.baseCamp = place
        try commit(next)
    }
    public func export() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(journal)
    }
    private func validate(type: PlaceType, place: Place, date: Date, note: String, now: Date) throws {
        guard date <= now else { throw JournalError.futureDate }
        guard place.types.contains(type) else { throw JournalError.invalidType }
        guard note.count <= 4_000 else { throw JournalError.noteTooLong }
    }
    private func commit(_ next: Journal) throws {
        try storage.save(next, replacing: journal)
        journal = try storage.load()
    }
}

/// Itineraries. Place snapshots keep stops readable if the catalog changes. Trips live in the
/// journal as "trip:<UUID>" items, so iCloud and the RivSpotter account carry them like visits.
public struct TripStop: Codable, Equatable, Identifiable, Sendable {
    /// Each stop's own ID, so a trip can stop at the same place more than once (down and back).
    /// Stops saved before it existed have none and go by their place, which was unique then.
    public var stopID: String? = nil
    public var id: String { stopID ?? place.id }
    public var place: Place
    public var visitID: UUID?
    /// Set on the website, which keeps a note and a visit day per stop. Kept so a trip edited on
    /// both never loses them.
    public var note: String? = nil
    public var visitDate: String? = nil
    // Synced as "id", the name the website gives its stop IDs.
    private enum CodingKeys: String, CodingKey { case stopID = "id", place, visitID, note, visitDate }
}
public struct Trip: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public var name: String
    public var stops: [TripStop]
    public let createdAt: Date
    /// The most stops a trip can hold, so one trip always fits in a single synced item.
    public static let maxStops = 50
}
public enum TripError: LocalizedError {
    case invalidName, missingTrip, missingStop, invalidMove, duplicateStop, tooManyStops, unreadable
    public var errorDescription: String? {
        switch self {
        case .invalidName: "Enter a trip name."
        case .missingTrip: "This trip could not be found."
        case .missingStop: "This stop could not be found."
        case .invalidMove: "This stop could not be moved."
        case .duplicateStop: "This place is already on the trip."
        case .tooManyStops: "A trip can have up to \(Trip.maxStops) stops. Start another trip for the rest."
        case .unreadable: "Your trips could not be read. The file has been left untouched."
        }
    }
}
/// Where trips are kept: the journal in the app, or a plain file (the original format, read once
/// to move trips into the journal).
public protocol TripPersistence: AnyObject {
    func loadTrips() throws -> [Trip]
    func saveTrips(_ next: [Trip], replacing previous: [Trip]) throws
}

/// The original trips.json, one file holding every trip.
public final class TripFile: TripPersistence {
    private struct Archive: Codable { let version: Int; var trips: [Trip] }
    public let url: URL
    public init(url: URL) { self.url = url }
    public func loadTrips() throws -> [Trip] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        do {
            let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: url))
            guard archive.version == 1, Set(archive.trips.map(\.id)).count == archive.trips.count,
                  archive.trips.allSatisfy({ Set($0.stops.map(\.id)).count == $0.stops.count }) else { throw TripError.unreadable }
            return archive.trips
        } catch { throw TripError.unreadable }
    }
    public func saveTrips(_ next: [Trip], replacing previous: [Trip]) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(Archive(version: 1, trips: next))
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
}

public final class TripStore {
    public private(set) var trips: [Trip]
    private let persistence: TripPersistence
    public convenience init(url: URL) throws { try self.init(persistence: TripFile(url: url)) }
    public init(persistence: TripPersistence) throws {
        self.persistence = persistence
        trips = try persistence.loadTrips()
    }
    /// Picks up trips another device or the account changed.
    public func reload() throws { trips = try persistence.loadTrips() }
    @discardableResult public func create(name: String) throws -> UUID {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, clean.count <= 120 else { throw TripError.invalidName }
        let trip = Trip(id: UUID(), name: clean, stops: [], createdAt: Date())
        try save(trips + [trip]); return trip.id
    }
    /// Delete only the itinerary and its links; visits remain in the journal.
    public func delete(id: UUID) throws {
        guard trips.contains(where: { $0.id == id }) else { throw TripError.missingTrip }
        try save(trips.filter { $0.id != id })
    }
    /// Adds a stop at the end. The same place can be on a trip more than once.
    public func add(place: Place, to trip: UUID) throws {
        try change(trip) { item in
            guard item.stops.count < Trip.maxStops else { throw TripError.tooManyStops }
            item.stops.append(TripStop(stopID: UUID().uuidString, place: place, visitID: nil))
        }
    }
    public func moveStop(in trip: UUID, from: Int, to: Int) throws {
        try change(trip) { item in
            guard item.stops.indices.contains(from), item.stops.indices.contains(to) else { throw TripError.invalidMove }
            let stop = item.stops.remove(at: from); item.stops.insert(stop, at: to)
        }
    }
    /// Moves the stops at `offsets` so they land before the stop at `destination`, as a list's
    /// drag to reorder reports it. `destination` counts positions in the list before the move.
    public func moveStops(in trip: UUID, fromOffsets offsets: IndexSet, toOffset destination: Int) throws {
        try change(trip) { item in
            guard !offsets.isEmpty, offsets.allSatisfy(item.stops.indices.contains),
                  (0...item.stops.count).contains(destination) else { throw TripError.invalidMove }
            let moving = offsets.map { item.stops[$0] }
            let before = offsets.filter { $0 < destination }.count
            var rest = item.stops.enumerated().filter { !offsets.contains($0.offset) }.map(\.element)
            rest.insert(contentsOf: moving, at: destination - before)
            item.stops = rest
        }
    }
    public func rename(id: UUID, to name: String) throws {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, clean.count <= 120 else { throw TripError.invalidName }
        try change(id) { $0.name = clean }
    }
    /// Removes one stop, named by its ID. A place ID removes the first stop at that place.
    public func removeStop(in trip: UUID, place stop: String) throws {
        try change(trip) { item in
            guard let index = Self.index(of: stop, in: item) else { throw TripError.missingStop }
            item.stops.remove(at: index)
        }
    }
    /// Links a visit to one stop, named by its ID. A place ID links the first stop at that place.
    public func attach(visit: UUID, to stop: String, in trip: UUID) throws {
        try change(trip) { item in
            guard let index = Self.index(of: stop, in: item) else { throw TripError.missingStop }
            item.stops[index].visitID = visit
        }
    }
    private static func index(of stop: String, in trip: Trip) -> Int? {
        trip.stops.firstIndex { $0.id == stop } ?? trip.stops.firstIndex { $0.place.id == stop }
    }
    private func change(_ id: UUID, _ body: (inout Trip) throws -> Void) throws {
        var next = trips
        guard let index = next.firstIndex(where: { $0.id == id }) else { throw TripError.missingTrip }
        try body(&next[index]); try save(next)
    }
    private func save(_ next: [Trip]) throws {
        try persistence.saveTrips(next, replacing: trips)
        trips = next
    }
}
