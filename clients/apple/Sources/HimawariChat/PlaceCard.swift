import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(MapKit)
import MapKit
#endif

struct PlaceCard: View {
    let place: SharedPlace
    let width: CGFloat
    @Environment(\.openURL) private var openURL

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.bubbleRadius, style: .continuous)
        Button { if let url = mapsURL { openURL(url) } } label: {
            VStack(alignment: .leading, spacing: 0) {
                map
                    .frame(width: width, height: width * DesignTokens.Chat.placeMapShare)
                    .allowsHitTesting(false)
                VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                    Text(L.text("place.title"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.hmText)
                    if let address = place.address {
                        Text(address)
                            .font(.footnote)
                            .foregroundStyle(Color.hmMuted)
                            .lineLimit(2)
                    }
                }
                .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
                .padding(.vertical, DesignTokens.Chat.bubblePaddingY)
                .frame(width: width, alignment: .leading)
            }
            .background(Color.hmBubble)
            .clipShape(shape)
            .contentShape(shape)
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(L.text("place.title")))
        .accessibilityValue(Text(place.address ?? ""))
        .accessibilityHint(Text(L.text("place.open")))
        .accessibilityIdentifier("chat.attachment.tile")
    }

    @ViewBuilder
    private var map: some View {
        #if canImport(MapKit)
        let coordinate = CLLocationCoordinate2D(latitude: place.latitude, longitude: place.longitude)
        let span = max(Double(DesignTokens.Chat.placeMapMeters), (place.accuracy ?? 0) * 4)
        Map(initialPosition: .region(MKCoordinateRegion(center: coordinate, latitudinalMeters: span, longitudinalMeters: span)), interactionModes: []) {
            Marker(place.address ?? L.text("place.title"), coordinate: coordinate)
        }
        .mapStyle(.standard(pointsOfInterest: .excludingAll))
        #else
        Color.hmFill
        #endif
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
