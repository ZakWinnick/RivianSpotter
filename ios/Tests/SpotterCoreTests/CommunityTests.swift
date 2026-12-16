import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// Reviews and photos: the service's posts decode, reasons match the service, and photos leave
/// the device upright, no larger than 2,048 pixels, with no location data.
final class CommunityTests: XCTestCase {
    func testPostsDecodeAsTheServiceSendsThem() throws {
        let json = #"""
        {"posts":[{"id":"aaaaaaaa-1111-4111-8111-111111111111","placeId":"2","kind":"photo","text":"Lounge","createdAt":1765828800000,
          "photoUrl":"https://example.test/p.jpg?sig","author":{"id":"u1","name":"Trail Fox","isPublic":false}},
         {"id":"bbbbbbbb-1111-4111-8111-111111111111","placeId":"2","kind":"review","text":"Fast.","createdAt":1765742400000,
          "photoUrl":null,"author":{"id":"u2","name":"Zak","isPublic":true},"status":"hidden","reports":3,"reasons":["spam","personal-info"]}]}
        """#
        struct List: Decodable { let posts: [CommunityPost] }
        let posts = try JSONDecoder().decode(List.self, from: Data(json.utf8)).posts
        XCTAssertEqual(posts.count, 2)
        XCTAssertEqual(posts[0].photoURL?.host, "example.test")
        XCTAssertEqual(posts[0].created, Date(timeIntervalSince1970: 1_765_828_800))
        XCTAssertEqual(posts[1].photoURL, nil)
        XCTAssertEqual(posts[1].reports, 3)
        XCTAssertEqual(posts[1].reasons?.map(ReportReason.title(for:)), ["Spam", "Personal Info"])
    }

    func testAuthorsSayWhetherTheirProfileIsPublic() throws {
        let decode = { (json: String) in try JSONDecoder().decode(CommunityPost.Author.self, from: Data(json.utf8)) }
        XCTAssertEqual(try decode(#"{"id":"u1","name":"Trail Fox","isPublic":true}"#).isPublic, true)
        XCTAssertEqual(try decode(#"{"id":"u1","name":"Trail Fox","isPublic":false}"#).isPublic, false)
        XCTAssertEqual(try decode(#"{"id":"u1","name":"Trail Fox"}"#).isPublic, false)
    }

    func testPublicProfilesListEarnedAwardsInAppOrder() throws {
        let json = #"""
        {"id":"u2","alias":"Spotter 3JZ6","displayName":"Current Heading","memberSince":1764633600000,
         "awards":[{"id":"space-first","earnedAt":1760659200000},{"id":"first-stop","earnedAt":1760486400000},{"id":"retired","earnedAt":1}]}
        """#
        let profile = try JSONDecoder().decode(PublicProfile.self, from: Data(json.utf8))
        XCTAssertEqual(profile.name, "Current Heading")
        XCTAssertEqual(profile.memberSinceDate, Date(timeIntervalSince1970: 1_764_633_600))
        let definitions = try Awards.bundled()
        let earned = profile.earned(in: definitions)
        XCTAssertEqual(earned.map(\.award.id), ["first-stop", "space-first"])
        XCTAssertEqual(earned.first?.earnedAt, Date(timeIntervalSince1970: 1_760_486_400))
        let bare = try JSONDecoder().decode(PublicProfile.self, from: Data(#"{"id":"u3","alias":"Spotter K7QX","displayName":null}"#.utf8))
        XCTAssertEqual(bare.name, "Spotter K7QX")
        XCTAssertTrue(bare.earned(in: definitions).isEmpty)
        XCTAssertEqual(bare.memberSinceDate, nil)
        XCTAssertEqual(bare.handle, nil)
        let paged = try JSONDecoder().decode(PublicProfile.self, from: Data(#"{"id":"u4","alias":"Spotter K7QX","handle":"current-heading"}"#.utf8))
        XCTAssertEqual(paged.handle, "current-heading")
    }

    func testReasonsMatchTheService() {
        XCTAssertEqual(ReportReason.allCases.map(\.rawValue), ["spam", "offensive", "wrong-place", "personal-info", "other"])
        XCTAssertEqual(ReportReason.allCases.map(\.title), ["Spam", "Offensive", "Wrong Place", "Personal Info", "Something Else"])
    }

    /// A 4032×3024 phone photo stored sideways (orientation 6) with GPS.
    private func phonePhoto(width: Int = 4032, height: Int = 3024, orientation: Int = 6) throws -> Data {
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(red: 0.2, green: 0.4, blue: 0.3, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let image = try XCTUnwrap(context.makeImage())
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil))
        let properties: [CFString: Any] = [
            kCGImagePropertyOrientation: orientation,
            kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 37.7749, kCGImagePropertyGPSLatitudeRef: "N",
                                            kCGImagePropertyGPSLongitude: 122.4194, kCGImagePropertyGPSLongitudeRef: "W"],
            kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "Shot at home"],
        ]
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }
    private func properties(_ data: Data) throws -> [CFString: Any] {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        return try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
    }

    func testPhotosAreUprightSmallerAndCarryNoLocation() throws {
        let original = try phonePhoto()
        XCTAssertTrue(try properties(original)[kCGImagePropertyGPSDictionary] != nil)
        let prepared = try XCTUnwrap(PhotoPreparation.jpeg(from: original))
        let out = try properties(prepared)
        // Rotated upright and scaled: the long side is now the height.
        XCTAssertEqual(out[kCGImagePropertyPixelWidth] as? Int, 1536)
        XCTAssertEqual(out[kCGImagePropertyPixelHeight] as? Int, 2048)
        XCTAssertTrue(out[kCGImagePropertyGPSDictionary] == nil)
        XCTAssertEqual((out[kCGImagePropertyOrientation] as? Int) ?? 1, 1)
        let exif = out[kCGImagePropertyExifDictionary] as? [CFString: Any]
        XCTAssertTrue(exif?[kCGImagePropertyExifUserComment] == nil)
        XCTAssertTrue(prepared.count <= PhotoPreparation.maxBytes)
    }

    func testSmallPhotosAreNotEnlargedAndJunkIsRefused() throws {
        let small = try XCTUnwrap(PhotoPreparation.jpeg(from: try phonePhoto(width: 800, height: 600, orientation: 1)))
        let out = try properties(small)
        XCTAssertEqual(out[kCGImagePropertyPixelWidth] as? Int, 800)
        XCTAssertEqual(out[kCGImagePropertyPixelHeight] as? Int, 600)
        XCTAssertTrue(PhotoPreparation.jpeg(from: Data("not an image".utf8)) == nil)
    }

    func testProfilePicturesAreSquareSmallAndCarryNoLocation() throws {
        let avatar = try XCTUnwrap(PhotoPreparation.avatarJPEG(from: try phonePhoto()))
        let out = try properties(avatar)
        XCTAssertEqual(out[kCGImagePropertyPixelWidth] as? Int, 512)
        XCTAssertEqual(out[kCGImagePropertyPixelHeight] as? Int, 512)
        XCTAssertTrue(out[kCGImagePropertyGPSDictionary] == nil)
        let exif = out[kCGImagePropertyExifDictionary] as? [CFString: Any]
        XCTAssertTrue(exif?[kCGImagePropertyExifUserComment] == nil)
        // A small photo is cut to its own short side, never enlarged.
        let small = try properties(try XCTUnwrap(PhotoPreparation.avatarJPEG(from: try phonePhoto(width: 300, height: 200, orientation: 1))))
        XCTAssertEqual(small[kCGImagePropertyPixelWidth] as? Int, 200)
        XCTAssertEqual(small[kCGImagePropertyPixelHeight] as? Int, 200)
        XCTAssertTrue(PhotoPreparation.avatarJPEG(from: Data("not an image".utf8)) == nil)
        // Authors and public profiles carry the picture's link when there is one.
        let author = try JSONDecoder().decode(CommunityPost.Author.self, from: Data(#"{"id":"u1","name":"Trail Fox","isPublic":true,"avatarUrl":"https://example.test/a.jpg"}"#.utf8))
        XCTAssertEqual(author.avatarUrl, "https://example.test/a.jpg")
        let profile = try JSONDecoder().decode(PublicProfile.self, from: Data(#"{"id":"u1","alias":"Spotter K7QX","avatarUrl":"https://example.test/a.jpg"}"#.utf8))
        XCTAssertEqual(profile.avatarUrl, "https://example.test/a.jpg")
    }
}
