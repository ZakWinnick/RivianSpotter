import Foundation

/// Charger status and charging curves for Rivian Adventure Network stations: the feed the website
/// shows on RAN pages, published apart from the catalog and refreshed through the day. Stations
/// are keyed by `Place.stationID`. Values are checked the way the website checks them, and
/// anything out of range is left out rather than shown.
public struct RanPerformance: Sendable, Equatable {
    public struct Availability: Sendable, Equatable {
        public let working: Int
        public let total: Int
        /// When the network reported the count, if it did; otherwise when the feed checked it.
        public let reportedAt: Date?
        public let checkedAt: Date?
    }
    public struct Point: Sendable, Equatable {
        public let percent: Double
        public let kw: Double
    }
    public struct Curve: Sendable, Equatable {
        /// Model and battery pack, such as "R1 Gen 2 Max".
        public let label: String
        public let points: [Point]
        public let minutes20To80: Int?
        public let vehicleCount: Int?
    }
    public struct Station: Sendable, Equatable {
        public let availability: Availability?
        public let curves: [Curve]
    }

    public let stations: [String: Station]

    public static let feedURL = URL(string: "https://raw.githubusercontent.com/ZakWinnick/RivianSpotter/beta-ran-data/ran-performance.json")!

    public init(stations: [String: Station]) { self.stations = stations }

    /// Reads the feed, or returns nil if it isn't schema version 1.
    public static func decode(_ data: Data) -> RanPerformance? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              root["schemaVersion"] as? Int == 1,
              let stations = root["stations"] as? [String: Any] else { return nil }
        var result: [String: Station] = [:]
        for (id, value) in stations {
            guard let station = value as? [String: Any] else { continue }
            let checked = date(station["observedAt"])
            result[id] = Station(availability: availability(station["availability"], checkedAt: checked),
                                 curves: curves(station["curves"]))
        }
        return RanPerformance(stations: result)
    }

    private static func availability(_ value: Any?, checkedAt: Date?) -> Availability? {
        guard let value = value as? [String: Any],
              let working = integer(value["working"]), let total = integer(value["total"]),
              working >= 0, total >= 1, working <= total else { return nil }
        return Availability(working: working, total: total, reportedAt: date(value["reportedAt"]), checkedAt: checkedAt)
    }

    private static func curves(_ value: Any?) -> [Curve] {
        guard let list = value as? [Any] else { return [] }
        return list.compactMap { item in
            guard let curve = item as? [String: Any], let label = curve["label"] as? String,
                  let raw = curve["points"] as? [Any], raw.count >= 2 else { return nil }
            var points: [Point] = []
            for entry in raw {
                guard let pair = entry as? [Any], pair.count >= 2,
                      let percent = number(pair[0]), let kw = number(pair[1]),
                      (0...100).contains(percent), (0...2000).contains(kw) else { return nil }
                points.append(Point(percent: percent, kw: kw))
            }
            let minutes = integer(curve["minutes20To80"]).flatMap { $0 > 0 ? $0 : nil }
            let vehicles = integer(curve["vehicleCount"]).flatMap { $0 > 0 ? $0 : nil }
            return Curve(label: label, points: points, minutes20To80: minutes, vehicleCount: vehicles)
        }
    }

    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        return double.isFinite ? double : nil
    }
    private static func integer(_ value: Any?) -> Int? {
        guard let double = number(value), double == double.rounded(), abs(double) < 1_000_000 else { return nil }
        return Int(double)
    }
    private static func date(_ value: Any?) -> Date? {
        guard let text = value as? String else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}
