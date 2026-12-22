import Foundation

public struct ImageMemory: Sendable {
    public static let usualLimit = 64 * 1024 * 1024

    private let limit: Int
    private var images: [String: Data] = [:]
    private var oldestFirst: [String] = []
    public private(set) var bytes = 0

    public init(limit: Int = Self.usualLimit) {
        self.limit = limit
    }

    public mutating func image(_ ref: String) -> Data? {
        guard let data = images[ref] else { return nil }
        oldestFirst.removeAll { $0 == ref }
        oldestFirst.append(ref)
        return data
    }

    public mutating func keep(_ data: Data, for ref: String) {
        drop(ref)
        images[ref] = data
        oldestFirst.append(ref)
        bytes += data.count
        while bytes > limit, oldestFirst.count > 1 { drop(oldestFirst[0]) }
    }

    public mutating func forget(where unwanted: (String) -> Bool) {
        for ref in oldestFirst.filter(unwanted) { drop(ref) }
    }

    private mutating func drop(_ ref: String) {
        guard let data = images.removeValue(forKey: ref) else { return }
        oldestFirst.removeAll { $0 == ref }
        bytes -= data.count
    }
}

extension Data {
    @concurrent
    public static func decodedImage(from dataURL: String) async -> Data? {
        guard dataURL.hasPrefix("data:image/"), let comma = dataURL.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...]))
    }
}
