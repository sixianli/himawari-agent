import Foundation

public struct MessageSearchStep: Sendable, Equatable {
    public struct Line: Sendable, Equatable {
        public let text: String
        public let sender: String?
        public let group: String?
        public let at: Date?
    }

    public enum Place: Sendable, Equatable {
        case mac
        case recentOnly(days: Int?)
        case nowhere
    }

    public let place: Place
    public let people: [String]
    public let words: [String]
    public let from: Date?
    public let to: Date?
    public let lines: [Line]

    public init?(_ step: ProcessStep) {
        guard let call = DeviceActionCall(step), call.action == "messages.find" else { return nil }
        people = call.arguments["people"]?.strings ?? []
        words = call.arguments["words"]?.strings ?? []
        from = call.arguments["from"]?.string.flatMap { DeviceActionTime.localDate($0) }
        to = call.arguments["to"]?.string.flatMap { DeviceActionTime.localDate($0) }
        if let recent = StepOutput.value(named: "recent", in: step.output) {
            place = .recentOnly(days: recent.member("days")?.whole)
            lines = (recent.member("messages")?.items ?? []).compactMap { Self.line($0, group: nil) }
            return
        }
        let passages = StepOutput.value(named: "passages", in: step.output)
        place = passages == nil ? .nowhere : .mac
        lines = (passages?.items ?? []).flatMap { passage in
            let group = passage.member("group") == .bool(true) ? passage.member("name")?.word ?? passage.member("with")?.items.compactMap(\.word).joined(separator: "、") : nil
            return (passage.member("lines")?.items ?? []).compactMap { Self.line($0, group: group) }
        }
    }

    private static func line(_ node: JSONNode, group: String?) -> Line? {
        guard let text = node.member("text")?.word else { return nil }
        let mine = node.member("fromMe") == .bool(true)
        return Line(text: text, sender: mine ? nil : node.member("from")?.word ?? "", group: group, at: node.member("at")?.word.flatMap { DeviceActionTime.localDate($0.replacingOccurrences(of: " ", with: "T")) })
    }
}
