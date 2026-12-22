import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(MapKit)
import MapKit
#endif

struct PlacesMap: View {
    let places: [DayPlace]
    let route: [PlaceSpot]
    let height: CGFloat

    var body: some View {
        map
            .frame(height: height)
            .listRowInsets(EdgeInsets())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(label))
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier("places-map")
    }

    private var label: String {
        L.format("places.mapLabel", ListFormatter.localizedString(byJoining: places.map(PlaceText.name)))
    }

    @ViewBuilder
    private var map: some View {
        #if canImport(MapKit)
        Map(initialPosition: position, interactionModes: [.zoom]) {
            if route.count > 1 {
                MapPolyline(coordinates: route.map(\.coordinate), contourStyle: .geodesic)
                    .stroke(Color.hmText, style: StrokeStyle(lineWidth: PageLayout.routeWidth, lineCap: .round, lineJoin: .round))
            }
            ForEach(Array(places.enumerated()), id: \.element.id) { index, place in
                if places.count > 1 {
                    Marker(PlaceText.name(place), monogram: Text((index + 1).formatted()), coordinate: place.spot.coordinate)
                } else {
                    Marker(PlaceText.name(place), coordinate: place.spot.coordinate)
                }
            }
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
        .id(places.map(\.id) + ["\(route.count)"])
        #else
        Color.hmFill
        #endif
    }

    #if canImport(MapKit)
    private var position: MapCameraPosition {
        guard let first = places.first, places.dropFirst().allSatisfy({ $0.spot == first.spot }) else { return .automatic }
        let span = max(PageLayout.placeMapMeters, (first.accuracyMeters ?? 0) * 4)
        return .region(MKCoordinateRegion(center: first.spot.coordinate, latitudinalMeters: span, longitudinalMeters: span))
    }
    #endif
}

#if canImport(MapKit)
extension PlaceSpot {
    var coordinate: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}
#endif
