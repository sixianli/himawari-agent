import HimawariCore
import HimawariDesign
import SwiftUI

struct OwedThingPage: View {
    let store: OwedStore
    let itemId: String
    var messageOpener: DeveloperMessageOpener? = nil
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(M.owedTitle) {
            if let item = store.item(itemId) {
                thing(item)
                OwedWords(item: item, messageOpener: messageOpener, now: now)
                state(item)
                buttons(item)
            }
        }
        .overlay {
            if store.item(itemId) == nil {
                if store.phase == .failed {
                    LoadFailedState(title: M.owedLoadFailed) { await store.load() }
                } else {
                    LoadingState()
                }
            }
        }
        .refreshable { await store.load() }
        .task { if store.item(itemId) == nil { await store.load() } }
        .owedChangeAlert(store)
    }

    private func thing(_ item: OwedThing) -> some View {
        Section {
            Text(item.what)
                .foregroundStyle(Color.hmText)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("owed-what")
            DetailText(item.status == .owed ? M.owedMissingLabel : M.owedWasMissingLabel, item.missing)
            DetailText(M.owedProgressLabel, item.progress)
        }
    }

    @ViewBuilder
    private func state(_ item: OwedThing) -> some View {
        if !item.isWaiting {
            SettingsGroup(label: nil) {
                LabeledContent(M.owedNowLabel) {
                    Text(M.owedStatus(item.status)).foregroundStyle(Color.hmMuted)
                }
                    .accessibilityIdentifier("owed-now")
                if let note = item.note { DetailText(M.owedNoteLabel, note) }
            }
        }
    }

    @ViewBuilder
    private func buttons(_ item: OwedThing) -> some View {
        Group {
            if item.status == .asked, let option = item.question?.item {
                Section {
                    Button { Task { await store.accept(item) } } label: {
                        Text(option.label).foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("owed-accept")
                }
            }
            if item.isWaiting {
                Section {
                    Button { Task { await store.change(item, .drop) } } label: {
                        Text(M.owedDrop).foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("owed-drop")
                }
            } else if item.canPutBack {
                Section {
                    Button { Task { await store.change(item, .restore) } } label: {
                        Text(M.owedPutBack).foregroundStyle(Color.hmText)
                    }
                    .accessibilityIdentifier("owed-put-back")
                }
            }
        }
        .disabled(store.working.contains(item.itemId))
    }
}

struct OwedWords: View {
    let item: OwedThing
    let messageOpener: DeveloperMessageOpener?
    let now: () -> Date

    var body: some View {
        SettingsGroup(label: M.owedSaidLabel) {
            ForEach(item.requests) { request in
                if let opens = messageOpener?(request.threadId, request.messageId) {
                    Button(action: opens) { words(request) }
                        .rowButton()
                        .accessibilityHint(M.owedOpensMessage)
                        .accessibilityIdentifier("owed-said-\(request.messageId)")
                } else {
                    words(request)
                }
            }
        }
    }

    private func words(_ request: OwedThing.Request) -> some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(request.text.map { request.tapped ? M.owedTapped($0) : M.quoted($0) } ?? M.owedMessageGone)
                .foregroundStyle(request.text == nil ? Color.hmMuted : Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            Text(M.dayAndTime(request.saidAt, now: now()))
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}
