import Foundation
#if !STANDALONE_CORE_TESTS
import XCTest
@testable import SpotterCore
#endif

/// The app's title case matches the website's.
final class TitleCaseTests: XCTestCase {
    func testMatchesTheWebsite() {
        let cases = [
            ("Plan your visit", "Plan Your Visit"), ("Time-of-use rates", "Time-of-Use Rates"),
            ("Open to Other EVs", "Open to Other EVs"), ("Permit filed · No update since Apr 2025", "Permit Filed · No Update Since Apr 2025"),
            ("Average peak power (kW)", "Average Peak Power (kW)"), ("Syncing with iCloud", "Syncing With iCloud"),
            ("Back to the map", "Back to the Map"), ("Rivian Adventure Network pricing", "Rivian Adventure Network Pricing"),
            ("Know before you go", "Know Before You Go"), ("1B", "1B"), ("Note 1", "Note 1"), ("See vehicles", "See Vehicles"),
            ("Coming Soon · Under construction", "Coming Soon · Under Construction"), ("R1S charging", "R1S Charging"), ("", "")
        ]
        for (input, expected) in cases { XCTAssertEqual(input.titleCased, expected) }
    }
}
