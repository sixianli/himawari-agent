#if os(macOS) || os(Linux)
import Foundation

public struct MacAppName: Sendable, Equatable {
    public let bundleId: String
    public let name: String

    public init(bundleId: String, name: String) {
        self.bundleId = bundleId
        self.name = name
    }
}

public struct MacStepRequest: Sendable, Equatable {
    enum Move: Sendable, Equatable {
        case click
        case type(String)
        case shortcut([String])
    }

    public let job: UUID
    public let consequence: MacConsequence
    let app: String
    let move: Move
    let element: String?
    let label: String?

    public func step(in app: MacAppName, seen: [MacElement]) throws -> MacStep {
        guard self.app == app.name else { throw DeviceActionFailure(MacSoftwareReason.notWhatTheCardSays.reason) }
        return MacStep(bundleId: app.bundleId, kind: try kind(seen), consequence: consequence)
    }

    private func kind(_ seen: [MacElement]) throws -> MacStepKind {
        if case let .shortcut(keys) = move { return .shortcut(keys) }
        guard let element, let found = seen.first(where: { $0.token == element }) else { throw DeviceActionFailure(MacSoftwareReason.lookAgain.reason) }
        guard label == found.shownLabel else { throw DeviceActionFailure(MacSoftwareReason.notWhatTheCardSays.reason) }
        return switch move {
        case let .type(text): .type(text, into: found)
        case .click, .shortcut: .click(found)
        }
    }
}

public enum MacSoftwareRequest: Sendable, Equatable {
    case list(query: String?)
    case allow(MacAppName)
    case open(MacAppName, fileId: String?)
    case look(job: UUID, query: String?)
    case step(MacStepRequest)
    case finish(job: UUID)
    case putBack(copy: UUID)

    public static let names = ["mac_app.allow", "mac_app.change", "mac_app.commit", "mac_app.finish", "mac_app.list", "mac_app.look", "mac_app.open", "mac_app.put_back"]
    public static let readOnly: Set<String> = ["mac_app.finish", "mac_app.list", "mac_app.look", "mac_app.open"]

    public init(action: String, arguments: DeviceActionArguments) throws {
        switch action {
        case "mac_app.list": self = .list(query: try arguments.optionalString("query"))
        case "mac_app.allow": self = .allow(try Self.app(arguments))
        case "mac_app.open": self = .open(try Self.app(arguments), fileId: try arguments.optionalString("fileId"))
        case "mac_app.look": self = .look(job: try Self.id("job", arguments), query: try arguments.optionalString("query"))
        case "mac_app.change": self = .step(try Self.step(arguments, consequence: .none))
        case "mac_app.commit":
            guard let consequence = MacConsequence(rawValue: try arguments.string("consequence")), consequence != .none else { throw DeviceActionFailure(.badArguments) }
            self = .step(try Self.step(arguments, consequence: consequence))
        case "mac_app.finish": self = .finish(job: try Self.id("job", arguments))
        case "mac_app.put_back": self = .putBack(copy: try Self.id("copy", arguments))
        default: throw DeviceActionFailure(.notSupported)
        }
    }

    private static func app(_ arguments: DeviceActionArguments) throws -> MacAppName {
        MacAppName(bundleId: try arguments.string("bundleId"), name: try arguments.string("app"))
    }

    private static func id(_ key: String, _ arguments: DeviceActionArguments) throws -> UUID {
        guard let id = UUID(uuidString: try arguments.string(key)) else { throw DeviceActionFailure(.badArguments) }
        return id
    }

    private static func step(_ arguments: DeviceActionArguments, consequence: MacConsequence) throws -> MacStepRequest {
        let move: MacStepRequest.Move
        switch try arguments.string("step") {
        case "click": move = .click
        case "type": move = .type(try arguments.string("text"))
        case "shortcut":
            guard let keys = try arguments.optionalStrings("keys"), !keys.isEmpty else { throw DeviceActionFailure(.badArguments) }
            move = .shortcut(keys)
        default: throw DeviceActionFailure(.badArguments)
        }
        return MacStepRequest(
            job: try id("job", arguments), consequence: consequence, app: try arguments.string("app"), move: move,
            element: try arguments.optionalString("element"), label: try arguments.optionalString("label")
        )
    }
}

public extension MacElement {
    static let longestLabel = 200
    static let longestValue = 4000

    var shownLabel: String? {
        guard let label, !label.isEmpty else { return nil }
        return String(label.prefix(Self.longestLabel))
    }

    func again(in elements: [MacElement]) -> MacElement? {
        let same = elements.filter { $0.isTheSameControl(as: self) }
        if same.count < 2 { return same.first }
        let inPlace = same.filter { $0.frame == frame }
        return inPlace.count == 1 ? inPlace[0] : nil
    }

    func says(_ query: String) -> Bool {
        [label, value].contains { $0?.localizedCaseInsensitiveContains(query) == true }
    }

    var listed: JSONObject {
        var item: JSONObject = ["role": .string(role)]
        if let token { item["element"] = .string(token) }
        if let shownLabel { item["label"] = .string(shownLabel) }
        if holdsPassword { item["password"] = .bool(true) }
        if let value, !value.isEmpty {
            item["value"] = .string(String(value.prefix(Self.longestValue)))
            if value.count > Self.longestValue { item["valueCut"] = .bool(true) }
        }
        return item
    }

    var tellsSomething: Bool { token != nil || shownLabel != nil || value?.isEmpty == false }
}
#endif
