import HimawariCore
import HimawariDesign
import SwiftUI

struct MacSourcesSection: View {
    let store: MacSourcesStore

    var body: some View {
        if !store.macs.isEmpty {
            Section {
                NavigationLink(value: HerPage.Page.macMessages) {
                    HerLinkLabel(title: M.macMessagesTitle, icon: .message, value: M.macMessagesAccess(store.messages))
                }
                NavigationLink(value: HerPage.Page.macFolders) {
                    HerLinkLabel(title: M.macFoldersRow, icon: .deviceLaptop, value: store.folderCount == 0 ? M.macFoldersNone : M.macFolderCount(store.folderCount))
                }
            } header: {
                Text(M.onYourMac).foregroundStyle(Color.hmMuted)
            } footer: {
                Text(M.onYourMacNote).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct MacMessagesPage: View {
    let store: MacSourcesStore

    var body: some View {
        GroupedPage(M.macMessagesTitle) {
            if !store.macs.isEmpty {
                Section {
                    ForEach(store.macs) { mac in
                        LabeledContent {
                            Text(M.macMessagesState(mac.sources.messages)).foregroundStyle(Color.hmMuted)
                        } label: {
                            Text(store.macs.count == 1 ? M.yourMac : mac.name).foregroundStyle(Color.hmText)
                            Text(M.macMessagesKinds).foregroundStyle(Color.hmMuted)
                        }
                    }
                } footer: {
                    Text(store.messages == .notAllowed ? M.macMessagesAllow : M.macMessagesSwitch).foregroundStyle(Color.hmMuted)
                }
            }
            if store.readsMessages || store.keepsMessages, let days = store.keptDays {
                Section {
                    LabeledContent {
                        Text(store.keepsMessages ? M.macKept : M.macNotKept).foregroundStyle(Color.hmMuted)
                    } label: {
                        Text(M.macKeptDays(days)).foregroundStyle(Color.hmText)
                        Text(M.macKeptUse).foregroundStyle(Color.hmMuted)
                    }
                    .accessibilityIdentifier("mac-messages.kept")
                }
            }
            if store.keepsMessages {
                DestructiveRow(title: M.macDeleteKept, consequence: M.macDeleteKeptNote) {
                    Task { await store.deleteMessages(reason: M.macDeleteKeptReason) }
                }
                .disabled(store.deleting)
            }
            MacSourcesProblem(store: store)
        }
        .refreshable { await store.load() }
        .task { await store.load() }
    }
}

struct MacFoldersPage: View {
    let store: MacSourcesStore

    var body: some View {
        GroupedPage(M.macFoldersTitle) {
            if store.folderCount == 0, store.snapshot != nil {
                Section {
                    Text(M.macFoldersEmpty).foregroundStyle(Color.hmText)
                } footer: {
                    Text(M.macFoldersNote).foregroundStyle(Color.hmMuted)
                }
            }
            ForEach(sharing) { mac in
                Section {
                    ForEach(Array(mac.sources.folders.enumerated()), id: \.offset) { _, folder in
                        HerLinkLabel(title: folder.name, icon: .folder, value: folder.canChange ? M.accessReadsAndChanges : M.accessReads)
                            .accessibilityElement(children: .combine)
                    }
                } header: {
                    if store.macs.count > 1 { Text(mac.name).foregroundStyle(Color.hmMuted) }
                } footer: {
                    if mac.id == sharing.last?.id { Text(M.macFoldersNote).foregroundStyle(Color.hmMuted) }
                }
            }
            MacSourcesProblem(store: store)
        }
        .refreshable { await store.load() }
        .task { await store.load() }
    }

    private var sharing: [SharingMac] { store.macs.filter { !$0.sources.folders.isEmpty } }
}

private struct MacSourcesProblem: View {
    let store: MacSourcesStore

    var body: some View {
        if let problem = store.problem {
            Text(M.macSourcesProblem(problem))
                .font(.footnote)
                .foregroundStyle(Color.hmDanger)
                .outsideRowCard()
        }
    }
}
