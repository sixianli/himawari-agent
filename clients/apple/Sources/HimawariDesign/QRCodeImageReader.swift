#if canImport(Vision) && canImport(ImageIO)
import Foundation
import HimawariCore
import ImageIO
import Vision

public enum QRCodeImageReader {
    private static let lane = PictureLane("qr-code")

    public static func payloads(in data: Data) async -> [String] {
        let found = try? await lane.run {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
            else { return [String]() }
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            try lane.look(with: VNImageRequestHandler(cgImage: image, options: [:]), for: [request])
            return (request.results ?? []).compactMap(\.payloadStringValue)
        }
        return found ?? []
    }
}
#endif
