import SwiftUI
#if os(iOS)
import WidgetKit
#endif
#if SWIFT_PACKAGE
import SpotterCore
#endif

@MainActor
final class SpotterStore: ObservableObject {
    @Published private(set) var places: [Place] = [] { didSet { indexPlaces() } }
    /// Every ID and alias in the directory, so lookups don't scan all places on each screen draw.
    private var placeIndex: [String: Place] = [:]
    private func indexPlaces() {
        var index: [String: Place] = [:]
        for place in places {
            for id in [place.id] + place.aliases where index[id] == nil { index[id] = place }
        }
        placeIndex = index
    }
    @Published private(set) var journal = Journal()
    /// Award definitions bundled with the app; the website uses the same file.
    let awardDefinitions: [AwardDefinition] = (try? Awards.bundled()) ?? []
    /// Earned from visits and trips as they stand now, so a visit removed takes its award with it.
    var earnedAwards: [EarnedAward] { Awards.earned(awardDefinitions, journal: journal, trips: trips, catalog: places) }
    @Published private(set) var trips: [Trip] = []
    @Published private(set) var tripsAvailable = false
    private var tripStore: TripStore?
    @Published var error: String?
    @Published private(set) var ready = false
    @Published private(set) var unreadableRecordCount = 0
    private(set) var legacyJournalUnreadable = false
    private var repository: JournalRepository?
    private var catalogUpdates: CatalogUpdates?
    private var catalogCheck: Task<Void, Never>?
    private var lastCatalogAttempt: Date?
    @Published private(set) var updatingCatalog = false
    @Published private(set) var catalogCheckedAt: Date?
    /// The last failed check, shown in Settings. Automatic checks fail quietly (often just no
    /// signal); browsing screens show it only after the person asked to refresh.
    @Published private(set) var catalogNotice: String?
    @Published private var catalogNoticeRequested = false
    var catalogBanner: String? { catalogNoticeRequested ? catalogNotice : nil }
    let location = LocationService()
    let sync = CloudSyncStatus()
    /// The optional RivSpotter account and its journal sync.
    let account = AccountSession()
    #if os(iOS)
    /// Owned by the app delegate, which creates it at launch so a background relaunch can deliver a region entry.
    let arrival = ArrivalMonitor.shared
    #endif
    /// The App Group folder the widget reads, set only while the app uses the journal there.
    private var widgetDirectory: URL?
    private var snapshotWrite: Task<Void, Never>?

    init() {
        // A damaged bundled directory must not take the journal down with it.
        let bundled = try? Catalog.bundled()
        do {
            #if os(macOS)
            let storageName = "RivianSpotter-Preview"
            #else
            let storageName = "RivianSpotter"
            #endif
            var directory = try FileManager.default.url(for: .applicationSupportDirectory,
                in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent(storageName, isDirectory: true)
            // Trips used to live in this file, beside the original journal; they move into the journal.
            let legacyTrips = directory.appendingPathComponent("trips.json")
            #if os(iOS)
            // Moved before anything opens the journal. Without a group container the app keeps its
            // own folder and the widget has nothing to offer.
            if let group = try? SharedStore.directory() {
                switch (try? SharedStore.moveJournalIfNeeded(from: directory, to: group)) ?? .keptOld {
                case .moved, .notNeeded: directory = group; widgetDirectory = group
                case .keptOld:
                    // No snapshot, so the widget can't write visits into a journal the app isn't reading.
                    PlacesSnapshot.remove(from: group)
                    Self.reloadWidgets()
                    error = "Your journal couldn’t be moved for the widget yet. Your visits are safe; the app will try again next launch."
                }
            }
            #endif
            let cacheURL = directory.appendingPathComponent("directory-cache.json")
            let cached = CatalogSnapshot.cached(at: cacheURL, unlessOlderThan: bundled)
            places = cached?.catalog.places ?? bundled?.places ?? []
            indexPlaces() // didSet doesn't run during init
            catalogCheckedAt = cached?.checkedAt
            catalogUpdates = CatalogUpdates(cacheURL: cacheURL, snapshot: cached,
                                            minimumRevision: bundled?.revision ?? 0)
            #if os(iOS) && !targetEnvironment(simulator)
            let cloudEnabled = true
            #else
            let cloudEnabled = false
            #endif
            let storage = try CloudJournalStorage(url: directory.appendingPathComponent("journal.sqlite"), cloudEnabled: cloudEnabled)
            legacyJournalUnreadable = try storage.migrate(from: directory.appendingPathComponent("journal.json")) == .unreadable
            if (try? storage.migrateTrips(from: legacyTrips)) == .unreadable {
                self.error = TripError.unreadable.localizedDescription
            }
            do {
                let trips = try TripStore(persistence: storage)
                tripStore = trips; self.trips = trips.trips; tripsAvailable = true
            } catch { self.error = error.localizedDescription }
            let repository = try JournalRepository(storage: storage)
            self.repository = repository
            sync.start(storage: storage, enabled: cloudEnabled) { [weak self] in self?.refresh() }
            account.earnedAwards = { [weak self] in self?.earnedAwards ?? [] }
            account.attach(storage: storage, directory: directory) { [weak self] in self?.refresh() }
            PushNotifications.shared.attach(store: self, account: account)
            apply(repository)
            ready = true
            publishPlaces()
        } catch { self.error = error.localizedDescription }
        if places.isEmpty, error == nil {
            error = "The location directory couldn’t be loaded. Your visits and notes are safe. Check for location updates in Settings."
        }
    }
    /// Reloads the widget only when the journal changed: the widget opening the shared store can
    /// post a remote change that lands here, and an unconditional reload would loop.
    func refresh() {
        let before = journal
        let tripsBefore = trips
        do { try repository?.reload(); if let repository { apply(repository) } }
        catch { self.error = error.localizedDescription }
        if let tripStore { try? tripStore.reload(); trips = tripStore.trips }
        if journal != before { Self.reloadWidgets() }
        if journal != before || trips != tripsBefore { account.scheduleSync() }
    }
    /// Writes the checkable places for the widget off the main thread, one write after another so
    /// an older directory never lands last.
    private func publishPlaces() {
        #if os(iOS)
        arrival.update(places: places)
        #endif
        guard let directory = widgetDirectory, repository != nil else { return }
        let places = places, previous = snapshotWrite
        snapshotWrite = Task.detached(priority: .utility) {
            await previous?.value
            try? PlacesSnapshot.write(places, to: directory)
            SpotterStore.reloadWidgets()
        }
    }
    nonisolated private static func reloadWidgets() {
        #if os(iOS)
        WidgetCenter.shared.reloadAllTimelines()
        #endif
    }
    func refreshCatalog(force: Bool = false) async {
        if force { catalogNoticeRequested = true }
        // Pull-to-refresh during the launch check waits for that check instead of ending at once.
        if let catalogCheck { await catalogCheck.value; return }
        guard let catalogUpdates else { return }
        if !force, let lastCatalogAttempt, Date().timeIntervalSince(lastCatalogAttempt) < 15 * 60 { return }
        lastCatalogAttempt = Date()
        updatingCatalog = true
        let check = Task {
            do {
                let update = try await catalogUpdates.refresh()
                // A successful 304 or identical feed should not republish the whole directory
                // while the person is scrolling through it.
                if places != update.catalog.places {
                    places = update.catalog.places
                    publishPlaces()
                }
                catalogCheckedAt = update.checkedAt
                catalogNotice = nil
                catalogNoticeRequested = false
            } catch {
                catalogNotice = "Couldn’t check for location updates. Showing the directory you already have."
            }
        }
        catalogCheck = check
        await check.value
        catalogCheck = nil
        updatingCatalog = false
    }
    func currentPlace(_ saved: Place) -> Place {
        placeIndex[saved.id] ?? saved.aliases.lazy.compactMap { self.placeIndex[$0] }.first ?? saved
    }
    private func apply(_ repository: JournalRepository) {
        journal = repository.journal
        unreadableRecordCount = repository.unreadableRecordCount
    }
    /// Data that was kept but could not be shown. Informational: the journal stays usable.
    var storageNotice: String? {
        var parts: [String] = []
        if unreadableRecordCount > 0 {
            parts.append(unreadableRecordCount == 1
                ? "1 visit or saved place couldn’t be read, possibly because it was added with a newer version of RivSpotter. It’s kept and will appear after you update."
                : "\(unreadableRecordCount) visits or saved places couldn’t be read, possibly because they were added with a newer version of RivSpotter. They’re kept and will appear after you update.")
        }
        if legacyJournalUnreadable {
            parts.append("An older visit file on this device couldn’t be read. It was left untouched, and new visits save normally.")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }
    var visits: [Visit] { journal.visits.sorted { $0.visitedAt > $1.visitedAt } }
    func isSaved(_ place: Place) -> Bool {
        journal.savedPlaces.contains { $0.id == place.id || place.aliases.contains($0.id) }
    }
    func visits(to place: Place) -> [Visit] {
        journal.visits(to: place)
    }
    /// A place by ID or alias: the current directory first, then the copy kept with a visit,
    /// saved place, or Base Camp so journal entries still open after a listing is removed.
    func place(id: String) -> Place? {
        if let place = placeIndex[id] { return place }
        let kept = journal.visits.map(\.place) + journal.savedPlaces + [journal.baseCamp].compactMap { $0 }
            + trips.flatMap { $0.stops.map(\.place) }
        return kept.first { $0.id == id || $0.aliases.contains(id) }
    }
    var baseCamp: Place? { journal.baseCamp.map(currentPlace) }
    func isBaseCamp(_ place: Place) -> Bool {
        guard let id = journal.baseCamp?.id else { return false }
        return place.id == id || place.aliases.contains(id)
    }
    /// Directory places with at least one recorded visit, most recent visit first.
    var visitedPlaces: [Place] {
        var seen = Set<String>(), result: [Place] = []
        for visit in visits {
            let place = currentPlace(visit.place)
            if seen.insert(place.id).inserted { result.append(place) }
        }
        return result
    }
    @discardableResult
    func perform(_ action: (JournalRepository) throws -> Void) -> Bool {
        guard let repository else { error = JournalError.unreadable.localizedDescription; return false }
        do {
            try action(repository)
            apply(repository)
            Self.reloadWidgets()
            account.scheduleSync()
            return true
        } catch { self.error = error.localizedDescription; return false }
    }
    func export() -> Data? {
        do { return try repository?.export() }
        catch { self.error = error.localizedDescription; return nil }
    }
    func takeError() -> String? {
        let message = error
        error = nil
        return message
    }
    @discardableResult func performTrip(_ action: (TripStore) throws -> Void) -> Bool {
        guard let tripStore else { error = TripError.unreadable.localizedDescription; return false }
        do { try action(tripStore); trips = tripStore.trips; account.scheduleSync(); return true }
        catch { self.error = error.localizedDescription; return false }
    }
}
