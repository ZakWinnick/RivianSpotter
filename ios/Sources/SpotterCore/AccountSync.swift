import Foundation
import CoreData

/// One journal item as the RivSpotter API sends and receives it. The keys, revisions and
/// newest-wins rule are the same as the private iCloud journal's events, so the two merge the same way.
public struct SyncChange: Codable, Equatable, Sendable {
    public let key: String
    public let revision: String
    /// Milliseconds since 1970. The server compares whole milliseconds, so the journal does too.
    public let updatedAt: Int64
    public let deleted: Bool
    /// The item's JSON, or nil for a deletion.
    public let payload: String?

    public init(key: String, revision: String, updatedAt: Int64, deleted: Bool, payload: String?) {
        self.key = key; self.revision = revision; self.updatedAt = updatedAt
        self.deleted = deleted; self.payload = deleted ? nil : payload
    }

    /// True when this change should replace `other`: a later time, then the larger revision.
    public func isNewer(than other: SyncChange) -> Bool {
        updatedAt != other.updatedAt ? updatedAt > other.updatedAt : revision > other.revision
    }

    /// The service's size limit for this item: trips carry a place snapshot for every stop.
    public var fitsService: Bool {
        (payload?.utf8.count ?? 0) <= (key.hasPrefix("trip:") ? 256 * 1024 : 16 * 1024)
    }

    /// Splits uploads into requests the service accepts: at most 500 changes, and under its 1 MB
    /// request limit measured as each change is actually encoded (escaping can nearly double a
    /// payload), plus the request's own framing.
    public static func batches(_ changes: [SyncChange], maxCount: Int = 500, maxBytes: Int = 900_000) -> [[SyncChange]] {
        let encoder = JSONEncoder()
        let framing = 16 // {"changes":[ ... ]}
        var result: [[SyncChange]] = [], current: [SyncChange] = [], bytes = framing
        for change in changes {
            let size = ((try? encoder.encode(change).count) ?? Int.max / 4) + 1
            if !current.isEmpty, current.count == maxCount || bytes + size > maxBytes {
                result.append(current); current = []; bytes = framing
            }
            current.append(change); bytes += size
        }
        if !current.isEmpty { result.append(current) }
        return result
    }

    /// January 1, 2020, the earliest time the account service accepts.
    public static let earliest: Int64 = 1_577_836_800_000
    static func milliseconds(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded(.down)) }
}

public extension CloudJournalStorage {
    /// The newest change for every key, deletions included.
    func syncChanges() throws -> [SyncChange] {
        let context = container.newBackgroundContext()
        return try context.performAndWait {
            try winners(in: context).compactMap { key, event in
                guard !key.hasPrefix("unkeyed:"), let revision = event.value(forKey: "revision") as? String,
                      let date = event.value(forKey: "modifiedAt") as? Date else { return nil }
                let deleted = event.value(forKey: "isTombstone") as? Bool ?? false
                let payload = (event.value(forKey: "payload") as? Data).flatMap { String(data: $0, encoding: .utf8) }
                // Items migrated from the first journal file are dated in the distant past, so any
                // real edit wins. The service starts at 2020, which keeps that order.
                return SyncChange(key: key, revision: revision, updatedAt: max(SyncChange.milliseconds(date), SyncChange.earliest),
                                  deleted: deleted, payload: payload)
            }.sorted { $0.key < $1.key }
        }
    }

    /// Adds the server's changes that are newer than this device's, the same way an iCloud event
    /// from another device would arrive. Returns the keys whose newest change is now the server's.
    @discardableResult
    func merge(remote: [SyncChange]) throws -> Set<String> {
        guard !remote.isEmpty else { return [] }
        // Only the newest server change per key matters.
        var newest: [String: SyncChange] = [:]
        for change in remote where newest[change.key].map({ change.isNewer(than: $0) }) ?? true { newest[change.key] = change }
        let local = Dictionary(uniqueKeysWithValues: try syncChanges().map { ($0.key, $0) })
        var matched = Set<String>()
        let context = container.newBackgroundContext()
        try context.performAndWait {
            var written = Set<String>()
            for (key, change) in newest {
                if let mine = local[key] {
                    if mine == change { matched.insert(key); continue }
                    guard change.isNewer(than: mine) else { continue }
                }
                insert(key: key, payload: change.payload.flatMap { $0.data(using: .utf8) },
                       date: Date(timeIntervalSince1970: Double(change.updatedAt) / 1000),
                       revision: change.revision, in: context)
                written.insert(key); matched.insert(key)
            }
            try compact(keys: written, in: context)
            if context.hasChanges { try context.save() }
        }
        return matched
    }
}

/// What this device has confirmed with one account: the revision the server holds for each key,
/// and where downloads continue. Stored as a small file next to the journal; deleting it only
/// means the next sync compares everything again.
public struct SyncLedger: Codable, Equatable, Sendable {
    public var accountID: String
    public var confirmed: [String: String] = [:]
    public var cursor: Int64 = 0
    public var lastSync: Date?

    public init(accountID: String) { self.accountID = accountID }

    /// Local changes the server doesn't have yet.
    public func pending(in changes: [SyncChange]) -> [SyncChange] {
        changes.filter { confirmed[$0.key] != $0.revision }
    }

    public static func load(from url: URL, accountID: String) -> SyncLedger {
        guard let data = try? Data(contentsOf: url),
              let ledger = try? JSONDecoder().decode(SyncLedger.self, from: data),
              ledger.accountID == accountID else { return SyncLedger(accountID: accountID) }
        return ledger
    }

    public func save(to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(self)
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
}
