import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
final class SentPhoto {
    enum Phase {
        case loading
        case shown(DecodedPicture)
        case failed
    }

    private(set) var phase: Phase

    init(_ picture: DecodedPicture? = nil) {
        phase = picture.map(Phase.shown) ?? .loading
    }

    func load(
        _ ref: String,
        from source: (@MainActor @Sendable (_ ref: String) async -> Data?)?,
        decode: @escaping @Sendable (Data) -> DecodedPicture?
    ) async {
        if case .shown = phase { return }
        guard let source else {
            phase = .failed
            return
        }
        phase = .loading
        var picture: DecodedPicture?
        if let data = await source(ref) {
            picture = await Task.detached(priority: .userInitiated) { decode(data) }.value
        }
        guard !Task.isCancelled else { return }
        phase = picture.map(Phase.shown) ?? .failed
    }

    func release() {
        phase = .loading
    }
}

@MainActor
enum SentPhotoTiles {
    private static let decoded = NSCache<NSString, DecodedPicture>()

    static func kept(_ ref: String, side: CGFloat) -> DecodedPicture? {
        decoded.object(forKey: key(ref, side))
    }

    static func keep(_ picture: DecodedPicture, _ ref: String, side: CGFloat) {
        decoded.setObject(picture, forKey: key(ref, side))
    }

    private static func key(_ ref: String, _ side: CGFloat) -> NSString {
        "\(ref)|\(Int(side))" as NSString
    }
}
