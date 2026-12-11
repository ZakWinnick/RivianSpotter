import Foundation
import CoreLocation

@main
struct DeviceServiceChecks {
    @MainActor static func main() throws {
        let service = LocationService(), manager = CLLocationManager()
        let catalog = try Catalog.bundled()
        let place = catalog.places.first(where: \.hasPreciseCoordinates)!
        let point = CLLocation(coordinate: CLLocationCoordinate2D(latitude: place.latitude!, longitude: place.longitude!),
                               altitude: 0, horizontalAccuracy: 100, verticalAccuracy: -1, timestamp: Date())
        let now = Date()
        precondition(LocationService.nearestResumeAction(authorization: .authorizedAlways, fix: nil, requesting: false, now: now) == .request)
        precondition(LocationService.nearestResumeAction(authorization: .authorizedAlways, fix: nil, requesting: true, now: now) == .wait)
        precondition(LocationService.nearestResumeAction(authorization: .authorizedAlways, fix: point, requesting: false, now: now) == .keep)
        precondition(LocationService.nearestResumeAction(authorization: .notDetermined, fix: nil, requesting: false, now: now) == .needsPermission)
        precondition(LocationService.nearestResumeAction(authorization: .denied, fix: point, requesting: false, now: now) == .denied)
        precondition(LocationService.nearestResumeAction(authorization: .restricted, fix: point, requesting: false, now: now) == .denied)
        service.locationManager(manager, didUpdateLocations: [point])
        precondition(service.distance(to: place)! < 1)
        precondition(service.distanceLabel(to: place) == "< 1 mi")
        let unlocated = catalog.places.first { !$0.hasPreciseCoordinates }!
        precondition(service.distance(to: unlocated) == nil)
        let far = catalog.places.first { $0.hasPreciseCoordinates && (service.distance(to: $0) ?? 0) > 1_000 }!
        precondition(service.nearestFirst([unlocated, far, place]).map(\.id) == [place.id, far.id, unlocated.id])
        print("PASS: Nearby distances use precise pins; unknown pins remain unknown")
        service.locationManager(manager, didFailWithError: CLError(.denied))
        precondition(service.location == nil && !service.requesting && service.needsSettings)
        precondition(service.message != nil)
        let fallback = service.nearestFirst([unlocated, far, place])
        precondition(zip(fallback, fallback.dropFirst()).allSatisfy {
            $0.guideName.localizedStandardCompare($1.guideName) != .orderedDescending
        })
        print("PASS: Denied location clears the fix and preserves manual-search guidance")
        let stale = CLLocation(coordinate: point.coordinate, altitude: 0, horizontalAccuracy: 100,
                               verticalAccuracy: -1, timestamp: Date().addingTimeInterval(-600))
        precondition(LocationService.nearestResumeAction(authorization: .authorizedAlways, fix: stale, requesting: false, now: now) == .request)
        precondition(LocationService.nearestResumeAction(authorization: .authorizedAlways, fix: stale, requesting: true, now: now) == .wait)
        service.locationManager(manager, didUpdateLocations: [stale])
        precondition(service.location == nil && service.message != nil)
        print("PASS: Stale location fixes are rejected")
    }
}
