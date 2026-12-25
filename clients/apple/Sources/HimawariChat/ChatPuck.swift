import HimawariCore
import HimawariDesign
import SwiftUI

extension AvatarMood {
    static func chat(line: ProcessLine?, offline: Bool, awaitingReply: Bool, composing: Bool, ownerAwaited: Bool) -> AvatarMood {
        if offline { return .offline }
        switch line {
        case .queued:
            return .preparing
        case let .working(doing):
            switch doing.activity {
            case .preparing: return .preparing
            case .thinking: return .thinking
            case .answering: return .answering
            case .step: return .working
            }
        case .waiting:
            return .waiting
        case .failed, .stopped, .done, nil:
            break
        }
        if ownerAwaited { return .waiting }
        if awaitingReply { return .preparing }
        if composing { return .listening }
        switch line {
        case .done:
            return .finished
        case .failed:
            return .failed
        default:
            return .idle
        }
    }

    var passes: Bool { self == .finished || self == .failed }
}

extension ChatStore {
    public func herPageMood(in threadId: String?, ownerAwaited: Bool) -> AvatarMood {
        guard let threadId else { return offlineShown ? .offline : .idle }
        let mood = AvatarMood.chat(
            line: newestLine(in: threadId),
            offline: offlineShown,
            awaitingReply: awaitsReply(in: threadId),
            composing: false,
            ownerAwaited: ownerAwaited
        )
        return mood.passes ? .idle : mood
    }

    public func runningRounds(in threadId: String?) -> Int {
        threadId.flatMap { details[$0] }?.runs.filter(\.isWorking).count ?? 0
    }
}

extension AvatarCargo {
    static func fetched(by tool: String?) -> AvatarCargo {
        switch tool {
        case "web_search", "web_fetch", "web_send", "browser":
            return .web
        case "mail_read":
            return .mail
        case "write", "edit", "workspace_file_apply":
            return .file
        default:
            return .pollen
        }
    }

    static func chat(line: ProcessLine?, tool: String?) -> AvatarCargo {
        guard case let .working(doing) = line, doing.activity == .step else { return .pollen }
        return fetched(by: tool)
    }
}

struct ChatPuck: View {
    static let finishedFor: Duration = .seconds(4)
    static let failedFor: Duration = .seconds(6)

    let mood: AvatarMood
    let cargo: AvatarCargo
    let open: (() -> Void)?
    var side: CGFloat?
    @State private var passing: AvatarMood?
    @PuckSide private var ownSide: CGFloat

    var body: some View {
        Group {
            if let open {
                Button(action: open) { disc }
                    .buttonStyle(.pressable)
                    .contentShape(Circle())
                    .accessibilityLabel(Text(L.text("chat.herPage")))
                    .accessibilityAddTraits(.isHeader)
            } else {
                disc
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: "Himawari"))
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .accessibilityIdentifier("chat.avatar.\(doing)")
        .onChange(of: mood) { _, next in
            passing = next.passes ? next : nil
        }
        .task(id: passing) {
            guard let shown = passing else { return }
            try? await Task.sleep(for: shown == .failed ? Self.failedFor : Self.finishedFor)
            if !Task.isCancelled, passing == shown { passing = nil }
        }
    }

    private var shown: AvatarMood {
        mood.passes ? (passing ?? .idle) : mood
    }

    private var doing: String {
        shown == .working ? "\(shown.rawValue).\(cargo.rawValue)" : shown.rawValue
    }

    private var disc: some View {
        GlassAvatar(side: side ?? ownSide, mood: shown, cargo: cargo)
    }
}

struct EmptyChatFlower: View {
    @State private var start = Date()

    var body: some View {
        VStack(spacing: DesignTokens.Chat.emptyWordmarkGap) {
            SunflowerMark(motion: .growingOnce(from: start))
                .frame(width: DesignTokens.Chat.emptyMark, height: DesignTokens.Chat.emptyMark)
            Wordmark(size: DesignTokens.Chat.emptyWordmarkSize, lineHeight: DesignTokens.Avatar.wordmarkLineHeight)
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
