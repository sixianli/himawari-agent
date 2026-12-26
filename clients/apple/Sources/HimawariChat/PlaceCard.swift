import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(MapKit)
import MapKit
#endif

struct PlaceTile: View {
    let place: SharedPlace

    var body: some View {
        PlaceMap(place: place)
            .overlay(alignment: .bottom) {
                Text(L.text("place.title"))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmText)
                    .lineLimit(1)
                    .padding(.horizontal, DesignTokens.Chat.listMarkerGap)
                    .padding(.vertical, DesignTokens.Chat.listGap)
                    .frame(maxWidth: .infinity)
                    .background(.regularMaterial)
            }
            .accessibilityElement(children: .contain)
    }
}

struct PlaceRow: View {
    let place: SharedPlace
    let side: CGFloat

    var body: some View {
        PictureBesideWords {
            PlaceMap(place: place)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Chat.attachRowTileRadius, style: .continuous))
        } words: {
            Text(L.text("place.title"))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmText)
        }
    }
}

struct PlacePage: View {
    let place: SharedPlace
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: DesignTokens.Chat.sentPageGap) {
            PlaceMap(place: place)
                .aspectRatio(1, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
            Text(L.text("place.title"))
                .hmType(DesignTokens.TypeScale.body)
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmText)
            if let address = place.address {
                Text(address)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.center)
                    .textSelection(.enabled)
            }
            if let url = mapsURL {
                Button(L.text("place.open")) { openURL(url) }
                    .buttonStyle(.bordered)
            }
        }
        .padding(DesignTokens.Chat.sentPageGap)
    }

    private var mapsURL: URL? {
        var components = URLComponents(string: "https://maps.apple.com/")
        components?.queryItems = [
            URLQueryItem(name: "ll", value: String(format: "%.5f,%.5f", place.latitude, place.longitude)),
            URLQueryItem(name: "q", value: place.address ?? L.text("place.title")),
        ]
        return components?.url
    }
}

struct PlaceMap: View {
    let place: SharedPlace

    var body: some View {
        #if canImport(MapKit)
        let coordinate = CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude)
        let span = max(Double(DesignTokens.Chat.placeMapMeters), (place.accuracy ?? 0) * 4)
        Map(initialPosition: .region(MKCoordinateRegion(center: coordinate, latitudinalMeters: span, longitudinalMeters: span)), interactionModes: []) {
            Marker(place.address ?? L.text("place.title"), coordinate: coordinate)
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        #else
        Color.hmFill
        #endif
    }
}
