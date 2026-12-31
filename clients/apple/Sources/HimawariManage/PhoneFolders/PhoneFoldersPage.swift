import HimawariCore
import HimawariDesign
import SwiftUI

struct PhoneFoldersPage: View {
    let store: PhoneFoldersStore
    let actions: DeviceActionsModel?
    @State private var picking = false

    static let permissionId = "files"

    var body: some View {
        GroupedPage(M.phoneFilesTitle) {
            Section {
                ServerSwitch(isOn: store.isOn) { on in
                    await store.turn(on: on)
                } label: {
                    Text(M.phoneFilesSwitch).foregroundStyle(Color.hmText)
                }
                .disabled(store.chosen == nil)
            } footer: {
                if store.chosen != nil, !store.isOn { Text(M.phoneFilesOff).foregroundStyle(Color.hmMuted) }
            }
            if store.isOn {
                Section {
                    ForEach(store.folders) { folder in
                        NavigationLink(value: HerPage.Page.phoneFolder(folder.id)) {
                            HerLinkLabel(title: folder.name, icon: folder.isCloudDrive ? .cloud : .folder, value: folder.canChange ? M.accessReadsAndChanges : M.accessReads)
                        }
                    }
                    Button { picking = true } label: { HerLinkLabel(title: M.phoneFolderAdd, icon: .plus) }
                        .accessibilityIdentifier("phone-folders.add")
                } header: {
                    Text(M.phoneFolders).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.phoneFoldersNote).foregroundStyle(Color.hmMuted)
                }
                if let actions { ReadingAbilities(model: actions, permissionId: Self.permissionId) }
            }
            PhoneFolderProblem(store: store)
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
            switch result {
            case let .success(folder): Task { await store.add(folder) }
            case .failure: store.say(.notAdded)
            }
        }
    }
}

struct PhoneFolderPage: View {
    let store: PhoneFoldersStore
    let folderId: String
    let back: () -> Void

    var body: some View {
        GroupedPage(folder?.name ?? M.phoneFilesTitle) {
            if let folder {
                Section {
                    Picker(folder.name, selection: Binding(
                        get: { folder.canChange },
                        set: { canChange in Task { await store.setCanChange(canChange, of: folderId) } }
                    )) {
                        Text(M.accessReads).tag(false)
                        Text(M.accessReadsAndChanges).tag(true)
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } footer: {
                    if folder.canChange { Text(M.phoneFolderChangesNote).foregroundStyle(Color.hmMuted) }
                }
                Section {
                    Button(M.phoneFolderDrop, role: .destructive) {
                        Task {
                            await store.drop(folderId)
                            if store.folder(folderId) == nil { back() }
                        }
                    }
                    .foregroundStyle(Color.hmDanger)
                } footer: {
                    Text(M.phoneFolderDropNote).foregroundStyle(Color.hmMuted)
                }
            }
            PhoneFolderProblem(store: store)
        }
        .task { await store.load() }
    }

    private var folder: ChosenFolder? { store.folder(folderId) }
}

private struct PhoneFolderProblem: View {
    let store: PhoneFoldersStore

    var body: some View {
        if let problem = store.problem {
            Text(M.phoneFolderProblem(problem))
                .font(.footnote)
                .foregroundStyle(Color.hmDanger)
                .outsideRowCard()
        }
    }
}
