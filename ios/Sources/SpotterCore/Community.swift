import Foundation
import ImageIO
import CoreGraphics
import UniformTypeIdentifiers

/// A review or photo on a place, as the RivSpotter service shows it. Moderators also see its
/// status, report count and the reasons given.
public struct CommunityPost: Codable, Identifiable, Equatable, Sendable {
    public struct Author: Codable, Equatable, Sendable {
        public let id: String
        public let name: String
        /// Whether the author made their profile public, so their name can open it.
        public let isPublic: Bool
        /// Their profile picture, a signed link valid for an hour; nil shows their initial.
        public let avatarUrl: String?
        public init(id: String, name: String, isPublic: Bool = false, avatarUrl: String? = nil) {
            self.id = id; self.name = name; self.isPublic = isPublic; self.avatarUrl = avatarUrl
        }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = try c.decode(String.self, forKey: .name)
            isPublic = try c.decodeIfPresent(Bool.self, forKey: .isPublic) ?? false
            avatarUrl = try c.decodeIfPresent(String.self, forKey: .avatarUrl)
        handle = try c.decodeIfPresent(String.self, forKey: .handle)
        }
    }
    public let id: String
    public let placeId: String
    public let kind: String
    public let text: String
    /// Milliseconds since 1970, as the service sends it.
    public let createdAt: Double
    public let photoUrl: String?
    public let author: Author?
    public var status: String? = nil
    public var reports: Int? = nil
    public var reasons: [String]? = nil

    public init(id: String, placeId: String, kind: String, text: String, createdAt: Double, photoUrl: String?, author: Author?,
                status: String? = nil, reports: Int? = nil, reasons: [String]? = nil) {
        self.id = id; self.placeId = placeId; self.kind = kind; self.text = text; self.createdAt = createdAt
        self.photoUrl = photoUrl; self.author = author; self.status = status; self.reports = reports; self.reasons = reasons
    }
    public var created: Date { Date(timeIntervalSince1970: createdAt / 1000) }
    public var photoURL: URL? { photoUrl.flatMap(URL.init(string:)) }
    public var authorName: String { author?.name ?? "RivSpotter Member" }
}

/// A profile its owner made public, as GET v1/profiles/{id} sends it: a name and earned awards,
/// never the journal behind them.
public struct PublicProfile: Decodable, Equatable, Sendable {
    public struct Award: Decodable, Equatable, Sendable {
        public let id: String
        /// Milliseconds since 1970.
        public let earnedAt: Double?
    }
    public let id: String
    public let alias: String
    public let displayName: String?
    public let awards: [Award]
    /// Milliseconds since 1970.
    public let memberSince: Double?
    /// The profile picture, a signed link valid for an hour.
    public let avatarUrl: String?
    /// The public page's address (rivspotter.com/u/<handle>), when the member has one.
    public let handle: String?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        alias = try c.decode(String.self, forKey: .alias)
        displayName = try c.decodeIfPresent(String.self, forKey: .displayName)
        awards = try c.decodeIfPresent([Award].self, forKey: .awards) ?? []
        memberSince = try c.decodeIfPresent(Double.self, forKey: .memberSince)
        avatarUrl = try c.decodeIfPresent(String.self, forKey: .avatarUrl)
    }
    private enum CodingKeys: String, CodingKey { case id, alias, displayName, awards, memberSince, avatarUrl, handle }

    public var name: String { (displayName?.isEmpty == false ? displayName : nil) ?? alias }
    public var memberSinceDate: Date? { memberSince.map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// The earned awards in the order the definitions list them, with the day each was earned.
    /// Awards the app doesn't know (retired or newer) are left out.
    public func earned(in definitions: [AwardDefinition]) -> [(award: AwardDefinition, earnedAt: Date?)] {
        var dates: [String: Double?] = [:]
        for award in awards where dates[award.id] == nil { dates[award.id] = award.earnedAt }
        return definitions.compactMap { d in
            guard let at = dates[d.id] else { return nil }
            return (d, at.map { Date(timeIntervalSince1970: $0 / 1000) })
        }
    }
}

/// Why someone reports a post. The raw values are what the service accepts.
public enum ReportReason: String, CaseIterable, Identifiable, Sendable {
    case spam, offensive, wrongPlace = "wrong-place", personalInfo = "personal-info", other
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .spam: "Spam"
        case .offensive: "Offensive"
        case .wrongPlace: "Wrong Place"
        case .personalInfo: "Personal Info"
        case .other: "Something Else"
        }
    }
    /// A reason as moderators read it, for any value the service sends.
    public static func title(for raw: String) -> String { ReportReason(rawValue: raw)?.title ?? raw }
}

/// Photos are redrawn before upload, so only the picture leaves the device: upright, at most
/// 2,048 pixels on the long side, as a JPEG with no location or camera data.
public enum PhotoPreparation {
    public static let maxEdge = 2048
    public static let maxBytes = 8 * 1024 * 1024

    public static func jpeg(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int else { return nil }
        // Never enlarge: a small photo keeps its own size.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(maxEdge, max(width, height)),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return encode(image)
    }

    public static let avatarEdge = 512

    /// A profile picture: the photo's centered square, upright, at most 512 pixels a side, as a
    /// JPEG with no location or camera data.
    public static func avatarJPEG(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0 else { return nil }
        // Decode upright with the short side at most 512 (never enlarged), then cut the middle square.
        let scale = min(1, Double(avatarEdge) / Double(min(width, height)))
        let longSide = max(1, Int((Double(max(width, height)) * scale).rounded(.up)))
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longSide,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let side = min(image.width, image.height, avatarEdge)
        let crop = CGRect(x: (image.width - side) / 2, y: (image.height - side) / 2, width: side, height: side)
        guard let square = image.cropping(to: crop) else { return nil }
        return encode(square)
    }

    private static func encode(_ image: CGImage) -> Data? {
        for quality in [0.85, 0.72, 0.6] {
            let output = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            // No metadata is added: the image alone, with no EXIF, GPS or maker data.
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { return nil }
            if output.length <= maxBytes { return output as Data }
        }
        return nil
    }
}
