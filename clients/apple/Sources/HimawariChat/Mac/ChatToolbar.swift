#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct ChatToolbar: ToolbarContent {
    let store: ChatStore
    let threadId: String
    let mood: AvatarMood
    let cargo: AvatarCargo
    let toggleBackground: () -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            ChatNow(mood: mood, cargo: cargo, status: ChatNow.status(store: store, threadId: threadId))
        }
        .sharedBackgroundVisibility(.hidden)
        if let strip = store.ongoing(in: threadId).strip {
            ToolbarSpacer(.flexible)
            ToolbarItem {
                Button(action: toggleBackground) {
                    Label {
                        Text(Self.words(strip))
                    } icon: {
                        Icon(.stack2, size: DesignTokens.Mac.toolbarIcon)
                    }
                    .labelStyle(.titleAndIcon)
                }
                .help(L.text("background.title"))
                .accessibilityIdentifier("chat.backgroundWork")
            }
        }
    }

    static func words(_ strip: OngoingWork.Strip) -> String {
        switch strip {
        case let .waiting(count, _): L.format("background.waiting", count)
        case let .working(count): L.format("background.toolbar", count)
        }
    }
}

struct ChatNow: View {
    let mood: AvatarMood
    let cargo: AvatarCargo
    let status: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: DesignTokens.Mac.toolbarGap) {
            ChatPuck(mood: mood, cargo: cargo, open: nil, side: DesignTokens.Mac.toolbarAvatar)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: "Himawari")
                    .hmType(DesignTokens.TypeScale.macToolbarTitle)
                    .foregroundStyle(Color.hmText)
                if let status {
                    Text(status)
                        .hmType(DesignTokens.TypeScale.macSmall)
                        .foregroundStyle(Color.hmMuted)
                        .lineLimit(1)
                        .transition(reduceMotion ? .identity : .opacity)
                        .accessibilityIdentifier("chat.status")
                }
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: status)
        .accessibilityElement(children: .contain)
    }

    static func status(store: ChatStore, threadId: String) -> String? {
        if store.offlineShown { return L.text("chat.reconnecting") }
        guard let line = store.newestLine(in: threadId) else {
            return store.awaitsReply(in: threadId) ? L.text("process.preparing") : nil
        }
        return status(line) ?? (store.awaitsReply(in: threadId) ? L.text("process.preparing") : nil)
    }

    static func status(_ line: ProcessLine) -> String? {
        switch line {
        case .queued: L.text("process.queued")
        case .working(let doing):
            switch doing.activity {
            case .preparing: L.text("process.preparing")
            case .thinking: L.text("process.thinking")
            case .answering: L.text("process.answering")
            case .step: ProcessRowView.stepText(doing)
            }
        case .waiting: L.text("process.waiting")
        case .failed, .stopped, .done: nil
        }
    }
}

public struct ChatCommands {
    public let addAttachment: (() -> Void)?
    public let showBackground: (() -> Void)?
    public let stop: (() -> Void)?
}

extension FocusedValues {
    @Entry public var chatCommands: ChatCommands?
}
#endif
