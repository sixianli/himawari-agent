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
        photoIds = StepOutput.list(named: "photos", in: step.output).compactMap { $0["photoId"]?.word }
        firstNumber = Int(max(call.arguments["skip"]?.number ?? 0, 0)) + 1
    }

    public func picked(by steps: [ProcessStep]) -> [CGRect] {
        let opened = DeviceActionCall.opened("photos.open", as: "photoId", by: steps)
        return photoIds.indices.filter { opened.contains(photoIds[$0]) }.map { PhotoGrid.share(of: $0, in: photoIds.count) }
    }
}

enum StepOutput {
    static func value(named name: String, in output: String?) -> JSONNode? {
        document(output).flatMap { value(named: name, in: $0) }
    }

    private static func document(_ output: String?) -> JSONNode? {
        guard let output, !output.hasSuffix(JSONNode.cutMark) else { return nil }
        return JSONNode.document(output)?.unpacked
    }

    private static func value(named name: String, in node: JSONNode) -> JSONNode? {
        for (key, value) in node.children {
            if key == name { return value }
            if let inner = self.value(named: name, in: value) { return inner }
        }
        return nil
    }

    static func list(named name: String, in output: String?) -> [[String: JSONNode]] {
        guard let document = document(output) else { return [] }
        return list(named: name, in: document).map { item in Dictionary(item.children.compactMap { key, value in key.map { ($0, value) } }, uniquingKeysWith: { first, _ in first }) }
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

extension JSONNode {
    var word: String? {
        if case let .string(text) = self { return text }
        return nil
    }

    var items: [JSONNode] {
        if case let .array(items) = self { return items }
        return []
    }

    var whole: Int? {
        if case let .number(text) = self { return Int(text) }
        return nil
    }

    func member(_ key: String) -> JSONNode? {
        children.first { $0.key == key }?.value
    }
}

struct DeviceActionCall {
    let action: String
    let arguments: JSONObject

    static func opened(_ action: String, as key: String, by steps: [ProcessStep]) -> Set<String> {
        Set(steps.compactMap { step -> String? in
            guard step.outcome == .done, let call = DeviceActionCall(step), call.action == action else { return nil }
            return call.arguments[key]?.string
        })
    }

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
