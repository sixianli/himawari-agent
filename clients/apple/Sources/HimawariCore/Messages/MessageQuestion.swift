import Foundation

public struct MessageQuestion: Sendable, Equatable {
    public let words: [String]
    public let people: [String]
    public let from: Date?
    public let to: Date?
    public let chatId: String?
    public let skip: Int

    public init(_ args: DeviceActionArguments, in timeZone: TimeZone = .current) throws {
        words = (try args.optionalStrings("words") ?? []).filter { !PhotoSearch.folded($0).isEmpty }
        people = (try args.optionalStrings("people") ?? []).filter { !PhotoSearch.folded($0).isEmpty }
        from = try args.optionalLocalDate("from", in: timeZone)
        to = try args.optionalLocalDate("to", in: timeZone)?.addingTimeInterval(60)
        chatId = try args.optionalString("chatId").flatMap { $0.isEmpty ? nil : $0 }
        skip = max(try args.optionalInteger("skip") ?? 0, 0)
        guard (from ?? .distantPast) < (to ?? .distantFuture) else { throw DeviceActionFailure(.badArguments) }
    }
}

public enum MessageFindingProblem: String, Sendable {
    case switchedOff = "MESSAGES_SWITCHED_OFF"
    case notAllowed = "MESSAGES_NOT_ALLOWED"
    case unreadable = "MESSAGES_UNREADABLE"

    public var failure: DeviceActionFailure { DeviceActionFailure(.system(rawValue)) }
}
