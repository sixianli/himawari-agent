import Foundation

public enum AvatarThing: String, CaseIterable, Sendable {
    case paper, folder, terminal, globe, window, key, pinwheel, diary, bubble, letter, handset, cards
    case laptop, blocks, coin, helper, board, mirror, note, calendar, bell, checklist, clock, scroll
    case toolbox, crate, watch, mobile, jigsaw, toggle, bulb, flask, medal, safe
    case pollen

    var hang: Double {
        switch self {
        case .letter: 0.27
        case .crate, .handset, .cards: 0.32
        case .pollen: 0.33
        case .bubble: 0.34
        case .globe, .helper, .toolbox: 0.36
        case .paper, .folder, .terminal, .coin, .bell, .bulb, .note: 0.38
        case .window, .laptop, .toggle, .jigsaw, .flask: 0.4
        case .diary, .clock, .safe: 0.42
        case .checklist, .medal: 0.44
        case .mirror: 0.45
        case .calendar, .blocks, .scroll, .key: 0.46
        case .board: 0.48
        case .pinwheel, .mobile, .watch: 0.5
        }
    }

    var tumbles: Bool { self != .globe && self != .pollen }
}

public enum AvatarDeed: String, CaseIterable, Sendable {
    case read, list, find, make, edit, run, send, ask, tell, peek, halt, drop, tick, rewind, wait, tap
}

public struct AvatarStep: Hashable, Sendable {
    public let thing: AvatarThing
    public let deed: AvatarDeed

    public static let unlisted = AvatarStep(.pollen, .run)

    public init(_ thing: AvatarThing, _ deed: AvatarDeed) {
        self.thing = thing
        self.deed = deed
    }

    public init(motion: String?) {
        let words = motion?.split(separator: ".", omittingEmptySubsequences: false).map(String.init) ?? []
        guard words.count == 2, let thing = AvatarThing(rawValue: words[0]), let deed = AvatarDeed(rawValue: words[1]) else {
            self = .unlisted
            return
        }
        self.init(thing, deed)
    }

    public var name: String { "\(thing.rawValue).\(deed.rawValue)" }
}
