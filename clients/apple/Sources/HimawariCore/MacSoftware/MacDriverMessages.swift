import Foundation

public struct MacDriverAnswer: Sendable, Equatable {
    public let failed: Bool
    public let text: String
    public let details: JSONObject

    public init(failed: Bool, text: String, details: JSONObject) {
        self.failed = failed
        self.text = text
        self.details = details
    }

    public var code: String? { details["code"]?.string }
    public var effect: String? { details["effect"]?.string }
    public var path: String? { details["path"]?.string }
}

public struct MacWindow: Sendable, Equatable {
    public let id: Int
    public let pid: Int
    public let frame: MacFrame

    public init?(_ value: DeviceActionValue) {
        guard let object = value.object, let id = object["window_id"]?.number.map({ Int($0) }), let pid = object["pid"]?.integer else { return nil }
        let bounds = object["bounds"]?.object
        self.id = id
        self.pid = pid
        frame = MacFrame(x: bounds?["x"]?.number ?? 0, y: bounds?["y"]?.number ?? 0, width: bounds?["width"]?.number ?? 0, height: bounds?["height"]?.number ?? 0)
    }
}

public struct MacFrame: Sendable, Equatable {
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct MacElement: Sendable, Equatable {
    static let passwordField = "AXSecureTextField"

    public let role: String
    public let subrole: String?
    public let token: String?
    public let identifier: String?
    public let label: String?
    public let value: String?
    public let frame: MacFrame?

    public init?(_ item: DeviceActionValue) {
        guard let object = item.object, let role = object["role"]?.string else { return nil }
        self.role = role
        subrole = object["subrole"]?.string
        token = object["element_token"]?.string
        identifier = object["automation_id"]?.string
        label = object["label"]?.string
        value = [role, subrole].contains(Self.passwordField) ? nil : object["value"]?.string
        frame = object["frame"]?.object.flatMap { frame in
            guard let x = frame["x"]?.number, let y = frame["y"]?.number, let width = frame["w"]?.number, let height = frame["h"]?.number else { return nil }
            return MacFrame(x: x, y: y, width: width, height: height)
        }
    }

    public var holdsPassword: Bool { [role, subrole].contains(Self.passwordField) }

    func isTheSameControl(as other: MacElement) -> Bool {
        role == other.role && subrole == other.subrole && identifier == other.identifier && label == other.label
    }
}

public extension MacDriverAnswer {
    var windows: [MacWindow] { items("windows").compactMap(MacWindow.init) }
    var elements: [MacElement] { items("elements").compactMap(MacElement.init) }
    var windowTitle: String? { elements.first { $0.role == "AXWindow" }?.label }

    private func items(_ key: String) -> [DeviceActionValue] {
        guard case let .array(items)? = details[key] else { return [] }
        return items
    }
}

struct MacDriverLines {
    private var pending = Data()

    mutating func add(_ data: Data) -> [Data] {
        pending.append(data)
        var lines: [Data] = []
        while let end = pending.firstIndex(of: 0x0A) {
            let line = pending[pending.startIndex..<end]
            if !line.isEmpty { lines.append(Data(line)) }
            pending = Data(pending[pending.index(after: end)...])
        }
        return lines
    }
}

enum MacDriverReply: Equatable {
    case answer(id: Int, MacDriverAnswer)
    case problem(id: Int, String)
    case other

    init(line: Data) {
        guard let object = try? JSONDecoder().decode(JSONObject.self, from: line), let id = object["id"]?.integer else {
            self = .other
            return
        }
        if let error = object["error"]?.object {
            self = .problem(id: id, error["message"]?.string ?? "")
            return
        }
        guard let result = object["result"]?.object else {
            self = .problem(id: id, "")
            return
        }
        var texts: [String] = []
        if case let .array(content)? = result["content"] {
            texts = content.compactMap { $0.object?["text"]?.string }
        }
        self = .answer(id: id, MacDriverAnswer(failed: result["isError"]?.bool ?? false, text: texts.joined(separator: "\n"), details: result["structuredContent"]?.object ?? [:]))
    }
}
