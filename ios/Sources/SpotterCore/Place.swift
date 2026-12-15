import Foundation

public enum PlaceType: String, Codable, CaseIterable, Identifiable, Sendable {
    case ran = "RAN", waypoint = "Waypoint", space = "Space"
    case service = "Service Center", demo = "Demo Center", outpost = "Outpost"
    public var id: String { rawValue }
    public var displayName: String { self == .ran ? "Rivian Adventure Network" : rawValue }
    public var mapColorHex: String {
        switch self {
        case .ran: "#b4621a"
        case .waypoint: "#7062a4"
        case .space: "#244e3c"
        case .demo: "#30536c"
        case .service: "#715a43"
        case .outpost: "#59612e"
        }
    }
    public var symbol: String {
        switch self {
        case .ran: "bolt.fill"
        case .waypoint: "bolt.car"
        case .space: "building.2"
        case .service: "wrench.and.screwdriver"
        case .demo: "steeringwheel"
        case .outpost: "mountain.2"
        }
    }
}

public struct PlacePhoto: Codable, Equatable, Sendable {
    public let imageURL: String
    public let sourceURL: String
    public let credit: String
    public let description: String
    public let scope: String
    public var isCategory: Bool { scope == "category" }
    public var safeImageURL: URL? {
        guard let url = URL(string: imageURL), url.scheme == "https",
              url.user == nil, url.password == nil,
              ["media.rivian.com", "photos.plugshare.com", "cdn10.localdatacdn.com", "cdn8.localdatacdn.com",
               "rivianspotter.com", "rivspotter.com", "app.rivspotter.com"].contains(url.host ?? "") else { return nil }
        return url
    }
    public var safeSourceURL: URL? {
        guard let url = URL(string: sourceURL), url.scheme == "https",
              url.user == nil, url.password == nil,
              ["rivian.com", "rivianspotter.com", "rivspotter.com", "app.rivspotter.com", "www.plugshare.com", "www.loc8nearme.com"].contains(url.host ?? "") else { return nil }
        return url
    }
}

public struct PlaceReliability: Codable, Equatable, Sendable {
    public let grade: String
    public let background: String
    public let foreground: String
}

public struct PlaceInformation: Codable, Equatable, Sendable {
    public let title: String
    public let facts: [PlaceFact]
    public let expandable: Bool
    public let sourceURL: String?
    public var reliability: PlaceReliability? = nil
    public var metrics: [PlaceFact]? = nil
    public var tags: [String]? = nil
    public var safeSourceURL: URL? {
        guard let sourceURL, let url = URL(string: sourceURL), url.scheme == "https",
              ["evroamer.com", "rivianroamer.com", "x.com", "twitter.com", "www.google.com", "google.com"].contains(url.host ?? ""), url.user == nil, url.password == nil else { return nil }
        if url.host == "rivianroamer.com", var destination = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            destination.host = "evroamer.com"
            return destination.url
        }
        return url
    }
}

/// A coming-soon site's permit filing, as reported publicly (for example by RAN Tracker).
public struct PlacePermit: Codable, Equatable, Sendable {
    public let stage: String
    public let stageLabel: String
    /// The full status line, such as "Coming Soon · Permit filed" or "Permit filed · No update since Oct 2022".
    public var label: String? = nil
    public let address: String
    public var addressNote: String? = nil
    public var siteName: String? = nil
    public var stalled: Bool? = nil
    public let reportedOn: String
    public let sourceURL: String
    public let sourceName: String
    public var safeSourceURL: URL? {
        guard let url = URL(string: sourceURL), url.scheme == "https", ["x.com", "twitter.com", "www.google.com", "google.com"].contains(url.host ?? ""),
              url.user == nil, url.password == nil else { return nil }
        return url
    }
}

public struct PlaceFact: Codable, Equatable, Sendable {
    public let title: String
    public let value: String
}

public struct Place: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let aliases: [String]
    public let slug: String
    public let name: String
    public let types: [PlaceType]
    public var directoryTypes: [PlaceType]? = nil
    public var browseTypes: [PlaceType] { directoryTypes ?? types }
    public let city: String
    public let region: String
    public let country: String
    public let address: String?
    public let latitude: Double?
    public let longitude: Double?
    public let coordinatePrecision: String
    public let status: String
    public let listed: Bool
    public let hours: String?
    public let serviceHours: String?
    public let sourceURL: String?
    public let checkedOn: String?
    public let chargerCount: Int?
    public let maxKw: Double?
    public let photo: PlacePhoto?
    public var information: [PlaceInformation]? = nil
    public var postalCode: String? = nil
    public var relatedPlaceIDs: [String]? = nil
    public var reliability: PlaceReliability? = nil
    public var bookingURL: String? = nil
    public var phone: String? = nil
    public var permit: PlacePermit? = nil
    /// "rivian-coming-soon" or "permit-filing" for planned sites.
    public var planningSource: String? = nil
    /// The Rivian Adventure Network station ID ("US-RIV-L…") that keys `RanPerformance`.
    public var stationID: String? = nil

    public var safeBookingURL: URL? {
        guard let bookingURL, let url = URL(string: bookingURL), url.scheme == "https",
              let host = url.host, host == "rivian.com" || host.hasSuffix(".rivian.com"),
              url.user == nil, url.password == nil else { return nil }
        return url
    }
    public var phoneURL: URL? {
        guard let phone else { return nil }
        let number = phone.filter { $0.isNumber || $0 == "+" }
        return number.isEmpty ? nil : URL(string: "tel:\(number)")
    }

    public var locality: String { [city, region, country].filter { !$0.isEmpty }.joined(separator: ", ") }
    public var typeLabel: String { isServiceAndDemo ? "Service + Demo Center" : types.map(\.displayName).joined(separator: " + ") }
    /// A Demo Center that also offers service, which Rivian calls a "Service + Demo Center". It's
    /// browsed under both kinds and labeled with both.
    public var isServiceAndDemo: Bool { browseTypes.contains(.demo) && types.contains(.service) }
    /// The short type line for cards and widgets: "RAN", "Waypoint", "Service + Demo Center".
    public var shortTypeLabel: String {
        isServiceAndDemo ? "Service + Demo Center" : browseTypes.map { $0 == .ran ? "RAN" : $0.rawValue }.joined(separator: " + ")
    }
    public var hasPreciseCoordinates: Bool {
        guard let latitude, let longitude else { return false }
        return latitude.isFinite && longitude.isFinite && abs(latitude) <= 90 && abs(longitude) <= 180
            && ["exact", "map-pin"].contains(coordinatePrecision)
    }
    public var hasMapCoordinates: Bool {
        guard let latitude, let longitude, latitude.isFinite, longitude.isFinite,
              abs(latitude) <= 90, abs(longitude) <= 180 else { return false }
        return hasPreciseCoordinates || (status == "planned" && ["city", "permit-address"].contains(coordinatePrecision))
    }
    /// Distance between catalog pins, independent of the user's current location.
    public func straightLineDistanceMiles(to other: Place) -> Double? {
        guard hasMapCoordinates, other.hasMapCoordinates,
              let latitude, let longitude, let otherLat = other.latitude, let otherLon = other.longitude else { return nil }
        let rad = Double.pi / 180
        let dlat = (otherLat - latitude) * rad, dlon = (otherLon - longitude) * rad
        let h = pow(sin(dlat / 2), 2) + cos(latitude * rad) * cos(otherLat * rad) * pow(sin(dlon / 2), 2)
        return 3958.8 * 2 * asin(sqrt(min(1, max(0, h))))
    }
    public func distanceLabel(to other: Place) -> String? {
        guard let miles = straightLineDistanceMiles(to: other) else { return nil }
        let value = miles < 0.1 ? "<0.1" : String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), miles)
        let prefix = hasPreciseCoordinates && other.hasPreciseCoordinates ? "" : "Approx. "
        return "\(prefix)\(value) mi"
    }
    /// Matches the website's four closest listed places within the same state or province.
    public func nearbyPlaces(in places: [Place]) -> [Place] { nearbyGroups(in: places).places }

    /// Nearby places as the website groups them: the closest Rivian places in the same state or
    /// province, then charging sites reported from permits and construction within 150 miles,
    /// with reports that have gone quiet kept apart.
    public struct NearbyGroups: Equatable, Sendable {
        public let places: [Place]
        public let reports: [Place]
        public let olderReports: [Place]
    }
    public func nearbyGroups(in places: [Place], limit: Int = 4, reportMiles: Double = 150) -> NearbyGroups {
        struct Candidate { let place: Place; let miles: Double }
        var candidates: [Candidate] = []
        for other in places where other.id != id && other.listed && other.region == region && other.country == country {
            candidates.append(Candidate(place: other, miles: straightLineDistanceMiles(to: other) ?? .infinity))
        }
        candidates.sort { (a: Candidate, b: Candidate) -> Bool in
            a.miles == b.miles ? a.place.id < b.place.id : a.miles < b.miles
        }
        var nearest: [Place] = [], reports: [Place] = [], older: [Place] = []
        for candidate in candidates {
            if candidate.place.planningSource == "permit-filing" {
                guard candidate.miles <= reportMiles else { continue }
                if candidate.place.permit?.stalled == true { older.append(candidate.place) } else { reports.append(candidate.place) }
            } else if nearest.count < limit {
                nearest.append(candidate.place)
            }
        }
        return NearbyGroups(places: nearest, reports: reports, olderReports: older)
    }
    public var statusLabel: String {
        if !listed { return "No Longer Listed" }
        switch status {
        case "planned": return permit.map { ($0.label ?? "Coming Soon · \($0.stageLabel)").titleCased } ?? "Coming Soon"
        case "open": return "Operating Location"
        case "temporarily-closed": return "Temporarily Closed"
        case "closed": return "Closed"
        default: return "Listed by Rivian"
        }
    }
    public var websiteURL: URL? { URL(string: "https://app.rivspotter.com/locations/\(slug)/") }
    public var safeSourceURL: URL? {
        guard let sourceURL, let url = URL(string: sourceURL), url.scheme == "https", url.host != nil else { return nil }
        return url
    }
    public func matches(_ query: String) -> Bool {
        let fields = "\(name) \(locality) \(address ?? "") \(permit?.address ?? "") \(typeLabel) \(types.map(\.rawValue).joined(separator: " "))"
        return query.split(whereSeparator: \.isWhitespace).allSatisfy {
            fields.localizedStandardContains(String($0))
        }
    }
}

/// Published status, grouped for browsing. Every current Rivian listing is "Listed"; only
/// coming-soon, closed, and removed listings get a group of their own.
public enum PlaceStatusGroup: String, CaseIterable, Identifiable, Sendable {
    case listed = "Listed", comingSoon = "Coming Soon"
    case temporarilyClosed = "Temporarily Closed", closed = "Closed", unlisted = "No Longer Listed"
    public var id: String { rawValue }
    public init(_ place: Place) {
        if !place.listed { self = .unlisted; return }
        switch place.status {
        case "planned": self = .comingSoon
        case "temporarily-closed": self = .temporarilyClosed
        case "closed": self = .closed
        default: self = .listed
        }
    }
}

public extension Place {
    var statusGroup: PlaceStatusGroup { PlaceStatusGroup(self) }
    /// Site features the directory publishes for this place (amenities, access, services), in
    /// published order without repeats. Nothing is inferred from the location type.
    var siteFeatures: [String] {
        var seen = Set<String>(), result: [String] = []
        for tag in (information ?? []).flatMap({ $0.tags ?? [] }) where seen.insert(tag).inserted { result.append(tag) }
        return result
    }
}

public struct PlaceFilter: Sendable {
    public enum Status: String, CaseIterable, Sendable {
        case all = "All Statuses", listed = "Listed", planned = "Coming Soon", unlisted = "No Longer Listed"
    }
    public var type: PlaceType? = nil
    public var status: Status = .all
    public var region = ""
    public var savedOnly = false
    public init() {}
    public var activeCount: Int { (type == nil ? 0 : 1) + (status == .all ? 0 : 1) + (region.isEmpty ? 0 : 1) + (savedOnly ? 1 : 0) }
    public func matches(_ place: Place, saved: Bool) -> Bool {
        guard type == nil || place.browseTypes.contains(type!), region.isEmpty || region == place.region,
              !savedOnly || saved else { return false }
        switch status {
        case .all: return true
        case .listed: return place.statusGroup == .listed
        case .planned: return place.listed && place.status == "planned"
        case .unlisted: return !place.listed
        }
    }
}

public enum PlaceClustering {
    /// Greedy map clustering. Each cluster is anchored at its first place, and a place joins a
    /// cluster only when it lies within one cell (span ÷ divisions) of that anchor on both axes.
    /// Anchors therefore stay at least a cell apart, so markers drawn at anchors don't overlap.
    public static func clusters(_ places: [Place], latitudeSpan: Double, longitudeSpan: Double,
                                divisions: Double = 8) -> [[Place]] {
        let latCell = max(latitudeSpan / divisions, 0.00001), lonCell = max(longitudeSpan / divisions, 0.00001)
        let mapped = places.filter(\.hasMapCoordinates).sorted {
            $0.latitude! == $1.latitude! ? $0.longitude! < $1.longitude! : $0.latitude! > $1.latitude!
        }
        var result: [[Place]] = []
        for place in mapped {
            if let index = result.firstIndex(where: {
                abs($0[0].latitude! - place.latitude!) < latCell && abs($0[0].longitude! - place.longitude!) < lonCell
            }) {
                result[index].append(place)
            } else { result.append([place]) }
        }
        // Greedy anchors can leave a singleton just outside an anchor's cell even when it is
        // extremely close to a member of that cluster. Absorb only those edge cases; keep the
        // existing anchor and all genuinely isolated markers, and recompute as the map zooms.
        let original = result
        let multi = original.indices.filter { original[$0].count > 1 }
        var absorbed = Set<Int>()
        for index in result.indices where result[index].count == 1 {
            let place = result[index][0]
            let match = multi.compactMap { candidate -> (Int, Double)? in
                let distance = original[candidate].map { member in
                    hypot((member.latitude! - place.latitude!) / latCell,
                          (member.longitude! - place.longitude!) / lonCell)
                }.min() ?? .infinity
                return distance < 0.25 ? (candidate, distance) : nil
            }.min { $0.1 == $1.1 ? $0.0 < $1.0 : $0.1 < $1.1 }
            if let (candidate, _) = match {
                result[candidate].append(place)
                absorbed.insert(index)
            }
        }
        result = result.enumerated().compactMap { absorbed.contains($0.offset) ? nil : $0.element }
        return result
    }

    /// Places within roughly 50 m of each other can't be separated by zooming.
    public static func isColocated(_ places: [Place]) -> Bool {
        let lats = places.compactMap(\.latitude), lons = places.compactMap(\.longitude)
        guard let minLat = lats.min(), let maxLat = lats.max(), let minLon = lons.min(), let maxLon = lons.max() else { return false }
        return maxLat - minLat < 0.0005 && maxLon - minLon < 0.0005
    }
}

public extension Place {
    /// The name shown in the app and the widget, without the service-center suffix.
    var guideName: String {
        name.replacingOccurrences(of: " - Service + Demo Center", with: "")
            .replacingOccurrences(of: " - Service Center", with: "")
    }
}

/// Decodes one array element without failing the whole array.
private struct Lenient<Value: Decodable>: Decodable {
    let value: Value?
    init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

public struct Catalog: Codable, Sendable {
    public let schemaVersion: Int
    public let revision: Int64?
    public let places: [Place]
    public init(schemaVersion: Int, places: [Place], revision: Int64? = nil) {
        self.schemaVersion = schemaVersion; self.places = places; self.revision = revision
    }
    public static func bundled() throws -> Catalog {
        #if SWIFT_PACKAGE
        let bundle = Bundle.module
        #else
        let bundle = Bundle.main
        #endif
        guard let url = bundle.url(forResource: "catalog", withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try validated(Data(contentsOf: url))
    }
    /// Reads a directory leniently so installed apps keep receiving updates as the website grows:
    /// location types this build doesn't know are dropped from a record, an out-of-range pin
    /// becomes "no pin", and an unreadable or ambiguous record is skipped. A response where
    /// most records are unusable is still rejected as a broken export.
    public static func validated(_ data: Data) throws -> Catalog {
        struct Header: Decodable { let schemaVersion: Int; let revision: Int64 }
        guard data.count <= 20 * 1024 * 1024,
              let header = try? JSONDecoder().decode(Header.self, from: data),
              header.schemaVersion == 1, header.revision > 0, header.revision <= 9_007_199_254_740_991,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let records = root["places"] as? [[String: Any]], !records.isEmpty else {
            throw CocoaError(.coderReadCorrupt)
        }
        let known = Set(PlaceType.allCases.map(\.rawValue))
        func outOfRange(_ value: Any?, _ limit: Double) -> Bool {
            guard let value, !(value is NSNull) else { return false }
            guard let number = value as? Double else { return true }
            return !number.isFinite || abs(number) > limit
        }
        let repaired = records.map { original -> [String: Any] in
            var record = original
            for key in ["types", "directoryTypes"] {
                if let values = record[key] as? [String] { record[key] = values.filter(known.contains) }
            }
            if outOfRange(record["latitude"], 90) || outOfRange(record["longitude"], 180) {
                record["latitude"] = NSNull(); record["longitude"] = NSNull(); record["coordinatePrecision"] = "unknown"
            }
            return record
        }
        let decoded = try JSONDecoder().decode([Lenient<Place>].self, from: JSONSerialization.data(withJSONObject: repaired))
        var identities = Set<String>(), places: [Place] = []
        for case let place? in decoded.map(\.value) where !place.id.isEmpty && !place.name.isEmpty && !place.types.isEmpty {
            // An identity claimed twice is ambiguous; the first record keeps it.
            let claimed = [place.id] + place.aliases.filter { !$0.isEmpty }
            guard identities.isDisjoint(with: claimed) else { continue }
            identities.formUnion(claimed)
            places.append(place)
        }
        guard places.count * 2 > records.count else { throw CocoaError(.coderReadCorrupt) }
        return Catalog(schemaVersion: 1, places: places, revision: header.revision)
    }

    /// Light checks for a directory this app already validated and cached itself.
    var isWellFormed: Bool {
        schemaVersion == 1 && (revision ?? 0) > 0 && (revision ?? 0) <= 9_007_199_254_740_991 &&
        !places.isEmpty && Set(places.map(\.id)).count == places.count
    }
    public func place(for id: String) -> Place? {
        places.first { $0.id == id || $0.aliases.contains(id) }
    }
    public func resolving(_ saved: Place) -> Place {
        place(for: saved.id) ?? saved.aliases.compactMap { place(for: $0) }.first ?? saved
    }
}

// MARK: - Title case

public extension String {
    /// Title case for headings, buttons, tabs, menu items and labels (not sentences), the same
    /// rule as the website: every word capitalized except articles, coordinating conjunctions and
    /// prepositions of three letters or fewer in the middle. Each " · " or ": " part is its own
    /// title. Words with a capital after the first letter, or a digit, stay as written (kW,
    /// iCloud, RivSpotter, R1S), and so do units. Used for labels that arrive with the directory,
    /// whose original wording the App Store version still matches on.
    var titleCased: String {
        let small: Set<String> = ["a", "an", "the", "and", "but", "or", "nor", "for", "so", "yet", "as", "at", "by",
                                  "in", "of", "off", "on", "per", "to", "up", "via", "vs"]
        let units: Set<String> = ["kw", "kwh", "mi", "km", "min", "mph", "hr", "hrs", "am", "pm"]
        func word(_ word: Substring, edge: Bool) -> String {
            guard let first = word.first, first.isLowercase, first.isLetter else { return String(word) }
            if word.dropFirst().contains(where: { $0.isUppercase || $0.isNumber }) { return String(word) }
            let lower = word.lowercased()
            if units.contains(lower) || (!edge && small.contains(lower)) { return String(word) }
            return first.uppercased() + word.dropFirst()
        }
        func title(_ part: Substring) -> String {
            // Split into words and the spaces, hyphens and slashes between them.
            var tokens: [(text: Substring, isWord: Bool)] = []
            var start = part.startIndex
            for index in part.indices where " -/".contains(part[index]) {
                if start < index { tokens.append((part[start..<index], true)) }
                tokens.append((part[index...index], false))
                start = part.index(after: index)
            }
            if start < part.endIndex { tokens.append((part[start...], true)) }
            let words = tokens.indices.filter { tokens[$0].isWord }
            return tokens.indices.map { index -> String in
                let token = tokens[index]
                guard token.isWord else { return String(token.text) }
                let lead = token.text.prefix { "(\"“‘'".contains($0) }
                return String(lead) + word(token.text.dropFirst(lead.count), edge: index == words.first || index == words.last)
            }.joined()
        }
        var result = "", rest = self[...]
        while let separator = rest.range(of: #"\s+[·—–]\s+|:\s+"#, options: .regularExpression) {
            result += title(rest[..<separator.lowerBound]) + rest[separator]
            rest = rest[separator.upperBound...]
        }
        return result + title(rest)
    }
}
