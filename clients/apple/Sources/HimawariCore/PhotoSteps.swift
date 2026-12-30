import Foundation

public enum PhotoGrid {
    public static let across = 3
    public static let cell = 400.0
    public static let gap = 8.0

    public static func size(of count: Int) -> (width: Double, height: Double) {
        let columns = max(min(across, count), 1)
        let rows = max((count + columns - 1) / columns, 1)
        return (Double(columns) * (cell + gap) + gap, Double(rows) * (cell + gap) + gap)
    }

    public static func origin(of index: Int, in count: Int) -> (x: Double, y: Double) {
        let columns = max(min(across, count), 1)
        return (gap + Double(index % columns) * (cell + gap), gap + Double(index / columns) * (cell + gap))
    }

    public static func share(of index: Int, in count: Int) -> CGRect {
        let whole = size(of: count)
        let start = origin(of: index, in: count)
        return CGRect(x: start.x / whole.width, y: start.y / whole.height, width: cell / whole.width, height: cell / whole.height)
    }
}

public struct PhotoSearchStep: Sendable, Equatable {
    public let words: [String]
    public let scenes: [String]
    public let near: String?
    public let from: Date?
    public let to: Date?
    public let photoIds: [String]
    public let firstNumber: Int

    public init?(_ step: ProcessStep) {
        guard let call = DeviceActionCall(step), call.action == "photos.find" else { return nil }
        words = call.arguments["words"]?.strings ?? []
        scenes = call.arguments["scenes"]?.strings ?? []
        near = call.arguments["near"]?.string
        from = call.arguments["from"]?.string.flatMap { DeviceActionTime.localDate($0) }
        to = call.arguments["to"]?.string.flatMap { DeviceActionTime.localDate($0) }
        photoIds = Self.photoIds(in: step.output)
        firstNumber = Int(max(call.arguments["skip"]?.number ?? 0, 0)) + 1
    }

    public func picked(by steps: [ProcessStep]) -> [CGRect] {
        let opened = Set(steps.compactMap { step -> String? in
            guard step.outcome == .done, let call = DeviceActionCall(step), call.action == "photos.open" else { return nil }
            return call.arguments["photoId"]?.string
        })
        return photoIds.indices.filter { opened.contains(photoIds[$0]) }.map { PhotoGrid.share(of: $0, in: photoIds.count) }
    }

    private static func photoIds(in output: String?) -> [String] {
        guard let output, !output.hasSuffix(JSONNode.cutMark), let document = JSONNode.document(output)?.unpacked else { return [] }
        return list(named: "photos", in: document).compactMap { photo in
            photo.children.first { $0.key == "photoId" }.flatMap { if case let .string(id) = $0.value { id } else { nil } }
        }
    }

    private static func list(named name: String, in node: JSONNode) -> [JSONNode] {
        for (key, value) in node.children {
            if key == name, case let .array(items) = value { return items }
            let inner = list(named: name, in: value)
            if !inner.isEmpty { return inner }
        }
        return []
    }
}

struct DeviceActionCall {
    let action: String
    let arguments: JSONObject

    init?(_ step: ProcessStep) {
        guard step.tool == "device_action",
              let input = step.input,
              let call = try? JSONDecoder().decode(JSONObject.self, from: Data(input.utf8)),
              let action = call["action"]?.string
        else { return nil }
        self.action = action
        arguments = call["arguments"]?.object ?? [:]
    }
}
