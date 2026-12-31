import HimawariCore
import HimawariDesign
import SwiftUI

struct ChatTrashPage: View {
    let store: ChatTrashStore
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(M.trashTitle) {
            switch store.phase {
            case .loading:
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .outsideRowCard()
            case .unreachable:
                LoadFailedState(title: M.chatTrashUnreachable) { await store.load() }
                    .outsideRowCard()
            case .loaded:
                if store.deletions.isEmpty {
                    UnavailableState(M.chatTrashEmpty, systemImage: IconName.trash.symbol)
                        .outsideRowCard()
                } else {
                    Section {
                        ForEach(store.deletions) { chat in
                            NavigationLink(value: HerPage.Page.trashedChat(chat)) {
                                SettingsRow(icon: nil, title: M.trashedChat(chat, now: now()), detail: chat.detail(among: store.deletions, now: now()))
                            }
                        }
                    }
                }
            }
        }
        .task { await store.load() }
    }
}

struct TrashedChatPage: View {
    let store: ChatTrashStore
    let chat: TrashedChat
    let back: () -> Void
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(M.trashedChat(chat, now: now())) {
            Section {
                HerLinkLabel(title: M.trashedChatRow, value: M.trashedRounds(chat.rounds))
                if chat.memories > 0 { HerLinkLabel(title: M.memoryTitle, value: M.trashedMemories(chat.memories)) }
                if chat.files > 0 { HerLinkLabel(title: M.trashedFilesRow, value: M.trashedFiles(chat.files)) }
            }
            if let days = chat.daysLeft(now: now()) {
                Text(M.purgedAfter(days))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .padding(.horizontal, SL.groupLabelPadding)
                    .outsideRowCard()
            }
            Section {
                Button {
                    Task { if await store.restore(chat) { back() } }
                } label: {
                    Text(M.putBack)
                        .foregroundStyle(Color.hmText)
                        .frame(maxWidth: .infinity)
                }
            }
            DestructiveRow(title: M.purgeNow) {
                Task { if await store.purge(chat, reason: M.purgeNow) { back() } }
            }
        }
        .disabled(store.working)
        .alert(M.actionFailed, isPresented: Binding(get: { store.failed }, set: { store.failed = $0 })) {}
    }
}

extension TrashedChat {
    private static let day: TimeInterval = 86_400

    func detail(among deletions: [TrashedChat], now: Date) -> String {
        let title = M.trashedChat(self, now: now)
        let looksTheSame = deletions.contains { $0.id != id && M.trashedChat($0, now: now) == title }
        let deleted = looksTheSame ? Timestamp.parse(deletedAt).map { M.deletedAt(SystemDate.dayAndTime($0, now: now)) } : nil
        return [deleted, daysLeft(now: now).map(M.daysLeft)].compactMap { $0 }.joined(separator: " · ")
    }

    func daysLeft(now: Date) -> Int? {
        Timestamp.parse(purgeAt).map { max(1, Int(($0.timeIntervalSince(now) / Self.day).rounded(.up))) }
    }
}
