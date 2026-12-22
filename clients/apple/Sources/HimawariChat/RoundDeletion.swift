import HimawariCore
import HimawariDesign
import SwiftUI

public struct ChatRoundDeletion: Sendable {
    public typealias Sheet = @MainActor (
        _ pick: ChatRoundPick,
        _ chooseMore: (() -> Void)?,
        _ close: @escaping () -> Void,
        _ deleted: @escaping (DeletedRounds) -> Void
    ) -> AnyView

    public let sheet: Sheet
    public let putBack: @MainActor (_ deletionId: String) async throws -> Void

    public init(sheet: @escaping Sheet, putBack: @escaping @MainActor (_ deletionId: String) async throws -> Void) {
        self.sheet = sheet
        self.putBack = putBack
    }
}

struct RoundPicking: Equatable {
    private(set) var rounds: Set<String>

    mutating func toggle(_ round: String) {
        if rounds.remove(round) == nil { rounds.insert(round) }
    }

    mutating func keep(_ present: Set<String>) {
        rounds.formIntersection(present)
    }
}

struct RoundMark: Equatable {
    let round: String
    let picked: Bool
    let leads: Bool

    static func marks(in rows: [ChatRow], picking: RoundPicking?) -> [String: RoundMark] {
        guard let picking else { return [:] }
        var led = Set<String>()
        var marks: [String: RoundMark] = [:]
        for row in rows {
            guard let round = row.roundId else { continue }
            marks[row.id] = RoundMark(round: round, picked: picking.rounds.contains(round), leads: row.messageId != nil && led.insert(round).inserted)
        }
        return marks
    }
}

struct RoundMarkedRow<Content: View>: View {
    let mark: RoundMark
    let pick: (String) -> Void
    @ViewBuilder let content: Content

    static var column: CGFloat { DesignTokens.Chat.attachRecentCheck + DesignTokens.Chat.replyQuoteGap }

    var body: some View {
        Button {
            pick(mark.round)
        } label: {
            HStack(alignment: .center, spacing: DesignTokens.Chat.replyQuoteGap) {
                circle.opacity(mark.leads ? 1 : 0)
                content.allowsHitTesting(false)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(mark.picked ? .isSelected : [])
        .accessibilityIdentifier(mark.leads ? "chat.round.pick" : "chat.round.part")
    }

    private var circle: some View {
        ZStack {
            if mark.picked {
                Circle().fill(Color.hmText)
                Icon(.check, size: DesignTokens.Chat.attachRowIcon).foregroundStyle(Color.hmOnText)
            } else {
                Circle().strokeBorder(Color.hmMuted)
            }
        }
        .frame(width: DesignTokens.Chat.attachRecentCheck, height: DesignTokens.Chat.attachRecentCheck)
        .accessibilityHidden(true)
    }
}

struct RoundPickHeader: View {
    let count: Int
    let cancel: () -> Void

    var body: some View {
        ZStack {
            Text(L.format("chat.pick.count", count))
                .font(.headline)
                .foregroundStyle(Color.hmText)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("chat.pick.count")
            HStack {
                Spacer()
                Button(L.text("chat.pick.cancel"), action: cancel)
                    .buttonStyle(.glass)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .tint(Color.hmText)
                    .accessibilityIdentifier("chat.pick.cancel")
            }
        }
        .padding(.horizontal, DesignTokens.Size.composerInsetX)
    }
}

struct RoundPickBar: View {
    let count: Int
    let delete: () -> Void

    var body: some View {
        Button(role: .destructive, action: delete) {
            Text(L.format("chat.pick.delete", count))
                .fontWeight(.semibold)
                .foregroundStyle(count == 0 ? Color.hmMuted : Color.hmDanger)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.capsule)
        .controlSize(.extraLarge)
        .disabled(count == 0)
        .accessibilityIdentifier("chat.pick.delete")
    }
}

struct DeletedRoundsLine: View {
    let rounds: Int
    let working: Bool
    let putBack: () -> Void

    var body: some View {
        HStack(spacing: DesignTokens.Chat.listMarkerGap) {
            Text(L.format("chat.deleted.line", rounds))
                .foregroundStyle(Color.hmMuted)
            Button(action: putBack) {
                Text(L.text("chat.deleted.putBack"))
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.hmText)
                    .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                    .contentShape(Rectangle())
            }
            .disabled(working)
            .accessibilityIdentifier("chat.deleted.putBack")
        }
        .hmType(DesignTokens.TypeScale.caption)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.deleted.line")
    }
}

extension ChatRow {
    var roundId: String? {
        switch self {
        case let .message(message): message.role == .system && message.runId == nil ? nil : ChatRounds.id(of: message)
        case let .process(runId, _, _, _, _), let .approvals(runId): runId
        case .streaming, .queued, .sent, .awaiting, .deleted: nil
        }
    }

    static func placing(_ deleted: DeletedRounds, in rows: [ChatRow]) -> [ChatRow] {
        var placed = rows
        let sequence: (ChatRow) -> Int? = { if case let .message(message) = $0 { message.sequence } else { nil } }
        var index: Int
        if let next = rows.firstIndex(where: { (sequence($0) ?? 0) > deleted.pick.from }) {
            index = next
            while index > 0, case let .process(runId, _, _, _, _) = rows[index - 1], runId == rows[next].roundId { index -= 1 }
        } else {
            index = (rows.lastIndex { sequence($0) != nil } ?? -1) + 1
        }
        placed.insert(.deleted(deleted.rounds), at: index)
        return placed
    }
}
