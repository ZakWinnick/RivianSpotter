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
        public init(id: String, name: String) { self.id = id; self.name = name }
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
