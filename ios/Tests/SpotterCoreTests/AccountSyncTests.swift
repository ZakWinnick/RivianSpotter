import Foundation
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// Two devices syncing through a stand-in for the account service, which keeps the newest
/// change per key exactly as the real service does.
final class AccountSyncTests: XCTestCase {
    private var directory: URL!
    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: directory) }

    private final class Server {
        var items: [String: SyncChange] = [:]
        func upload(_ changes: [SyncChange]) -> [String] {
            for change in changes where items[change.key].map({ change.isNewer(than: $0) }) ?? true { items[change.key] = change }
            return changes.map(\.key)
        }
    }
    private struct Device {
        let storage: CloudJournalStorage
        let repository: JournalRepository
        var ledger = SyncLedger(accountID: "account")
        mutating func sync(with server: Server) throws {
            let pending = ledger.pending(in: try storage.syncChanges())
            for key in server.upload(pending) { ledger.confirmed[key] = pending.first { $0.key == key }?.revision }
            let matched = try storage.merge(remote: Array(server.items.values))
            for key in matched { ledger.confirmed[key] = server.items[key]?.revision }
            try repository.reload()
        }
    }
    private func device(_ name: String) throws -> Device {
        let storage = try CloudJournalStorage(url: directory.appendingPathComponent("\(name).sqlite"), cloudEnabled: false)
        return Device(storage: storage, repository: try JournalRepository(storage: storage))
    }
    private func place(_ index: Int = 0) throws -> Place {
        let places = try Catalog.bundled().places.filter { $0.types.contains(.ran) && $0.status != "planned" }
        return places[index]
    }

    func testTwoDevicesConvergeOnVisitsEditsSavesAndDeletions() throws {
        let server = Server()
        var phone = try device("phone"), pad = try device("pad")
        let visit = try phone.repository.checkIn(at: place(), type: .ran, date: Date().addingTimeInterval(-3600), note: "First")
        try phone.repository.toggleSaved(place(1))
        try phone.sync(with: server)
        try pad.sync(with: server)
        XCTAssertEqual(pad.repository.journal, phone.repository.journal)
        XCTAssertEqual(pad.ledger.pending(in: try pad.storage.syncChanges()), [])

        // An edit on the iPad and a deletion on the iPhone both arrive on the other device.
        Thread.sleep(forTimeInterval: 0.01)
        try pad.repository.update(try XCTUnwrap(pad.repository.journal.visits.first { $0.id == visit.id }),
                                  date: visit.visitedAt, note: "Edited on iPad")
        try phone.repository.toggleSaved(place(1))
        try pad.sync(with: server)
        try phone.sync(with: server)
        try pad.sync(with: server)
        XCTAssertEqual(phone.repository.journal.visits.first?.note, "Edited on iPad")
        XCTAssertTrue(pad.repository.journal.savedPlaces.isEmpty)
        XCTAssertEqual(pad.repository.journal, phone.repository.journal)
        XCTAssertTrue(server.items["saved:\(try place(1).id)"]?.deleted == true)
    }

    func testOlderServerChangeNeverReplacesANewerLocalOne() throws {
        let server = Server()
        var phone = try device("phone")
        let visit = try phone.repository.checkIn(at: place(), type: .ran, date: Date().addingTimeInterval(-60), note: "Local")
        let key = "visit:\(visit.id.uuidString)"
        let older = SyncChange(key: key, revision: "00000000-0000-0000-0000-000000000000", updatedAt: SyncChange.earliest,
                               deleted: true, payload: nil)
        server.items[key] = older
        XCTAssertEqual(try phone.storage.merge(remote: [older]), [])
        try phone.repository.reload()
        XCTAssertEqual(phone.repository.journal.visits.first?.note, "Local")
        try phone.sync(with: server)
        XCTAssertEqual(server.items[key]?.deleted, false)
    }

    func testMigratedItemsAreDatedNoEarlierThanTheServiceAccepts() throws {
        let legacy = try JournalRepository(fileURL: directory.appendingPathComponent("journal.json"))
        try legacy.toggleSaved(place())
        let phone = try device("phone")
        try phone.storage.migrate(from: legacy.fileURL)
        let changes = try phone.storage.syncChanges()
        XCTAssertEqual(changes.count, 1)
        XCTAssertEqual(changes.first?.updatedAt, SyncChange.earliest)
        // Reading it back from the server matches what the device holds, so nothing is rewritten.
        XCTAssertEqual(try phone.storage.merge(remote: changes), [changes[0].key])
        XCTAssertEqual(try phone.storage.syncChanges(), changes)
    }

    func testLedgerIsPerAccount() throws {
        let url = directory.appendingPathComponent("ledger.json")
        var ledger = SyncLedger(accountID: "a")
        ledger.confirmed["basecamp"] = "rev"; ledger.cursor = 42
        try ledger.save(to: url)
        XCTAssertEqual(SyncLedger.load(from: url, accountID: "a"), ledger)
        XCTAssertEqual(SyncLedger.load(from: url, accountID: "b"), SyncLedger(accountID: "b"))
    }
}
