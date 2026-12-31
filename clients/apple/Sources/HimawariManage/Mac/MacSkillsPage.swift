#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI
import UniformTypeIdentifiers

extension EnvironmentValues {
    @Entry var skillConnections: ConnectionsStore? = nil
}

struct MacSkillsPage: View {
    enum Row: Hashable {
        case installing
        case skill(String)
    }

    let store: SkillsStore
    let connections: ConnectionsStore
    let opening: HerOpening?
    let talk: (String) -> Void
    var now: () -> Date = Date.init
    @State private var selection: Row?
    @State private var picking = false

    private var rows: [Row] {
        (store.importing == nil ? [] : [.installing]) + (store.own + store.bundled).map { .skill($0.name) }
    }

    var body: some View {
        ListAndDetail(rows, selection: $selection) {
            if let importing = store.importing {
                ListedRow(Row.installing) { ListedTitle(M.skillImportTitle(importing.package), detail: importing.package?.title) }
            }
            section(M.skillsYours, store.own)
            section(M.skillsBundled, store.bundled)
        } detail: { row in
            switch row {
            case .installing:
                PaneStack(close: store.dropImport) { SkillImportPage(store: store, back: store.dropImport) }
            case .skill(let name):
                PaneStack { MacSkillDetail(store: store, name: name, talk: talk, now: now) }
            }
        } nothing: {
            nothing
        }
        .toolbar {
            ToolbarSpacer(.flexible)
            ToolbarItem {
                Menu {
                    Button(M.skillAdd) { talk(M.skillAddDraft) }
                    Button(M.skillInstall) { picking = true }
                } label: {
                    Label(M.skillAddMenu, systemImage: "plus")
                }
                .menuIndicator(.hidden)
                .help(M.skillAddMenu)
                .accessibilityIdentifier("skills.add")
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: SkillImportPage.readable) { result in
            guard case .success(let url) = result else { return }
            selection = .installing
            Task { await store.preview(url) }
        }
        .environment(\.skillConnections, connections)
        .task { await store.load() }
        .onChange(of: opening, initial: true) { _, opening in
            if case .skill(let name) = opening?.target { selection = .skill(name) }
        }
    }

    @ViewBuilder
    private var nothing: some View {
        switch store.phase {
        case .loading: LoadingState()
        case .loaded: EmptyState(title: M.skillsEmpty, systemImage: "book")
        case .failed, .unsupported: LoadFailedState(title: M.skillsLoadFailed) { await store.load() }
        }
    }

    @ViewBuilder
    private func section(_ title: String, _ skills: [OwnerSkill]) -> some View {
        if !skills.isEmpty {
            Section {
                ForEach(skills) { skill in
                    ListedRow(Row.skill(skill.name)) { ListedTitle(skill.title, detail: note(skill)) }
                }
            } header: {
                ListedHeader(title)
            }
        }
    }

    private func note(_ skill: OwnerSkill) -> String {
        if skill.broken { return M.skillBroken }
        return skill.enabled ? skill.description : M.skillOff
    }
}

struct ConnectSkillApp: View {
    let connection: SkillConnection
    @Environment(\.skillConnections) private var store
    @State private var added: AppConnection?

    var body: some View {
        if let store {
            if let added {
                AppConnectionPage(store: store, name: added.name) { self.added = nil }
            } else {
                AddAppConnectionPage(store: store, starting: NewAppConnection(serverUrl: connection.url, title: connection.name), added: { added = $0 }, back: {})
            }
        }
    }
}

private struct MacSkillDetail: View {
    let store: SkillsStore
    let name: String
    let talk: (String) -> Void
    let now: () -> Date
    @State private var deleting = false
    @State private var changeFailed = false
    @State private var exportFailed = false

    var body: some View {
        DetailPane(store.skill(name)?.title ?? "") {
            if let skill = store.skill(name) {
                DetailSections {
                    SkillSections(store: store, skill: skill, talk: talk, now: now, changeFailed: $changeFailed)
                }
                DetailButtons { talking(skill) }
                if store.details[name]?.versions.isEmpty == false || returnsToBundled(skill) { DetailButtons { undoing(skill) } }
                if skill.origin == .bundled {
                    Text(M.skillBundledNote)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
            }
        }
        .overlay { SkillLoadState(store: store, name: name) }
        .task { await store.loadDetail(name) }
        .modifier(SkillQuestions(store: store, name: name, deleting: $deleting, changeFailed: $changeFailed, deleted: {}))
        .alert(M.skillExportFailed, isPresented: $exportFailed) {}
    }

    private func export(_ format: OwnerSkillArchive.Format) {
        Task {
            do {
                guard let file = await store.export(name, as: format) else { throw CocoaError(.fileWriteUnknown) }
                try MacFiles.save(file, named: file.lastPathComponent)
            } catch {
                exportFailed = true
            }
        }
    }

    private func talking(_ skill: OwnerSkill) -> some View {
        Group {
            Button(M.skillEdit) { talk(M.skillEditDraft(skill.title)) }
                .accessibilityIdentifier("skill.edit")
            if let named = NamedSkill(skill) {
                Button(M.skillNameInChat) { talk(NamedSkill.compose(named, text: "")) }
                    .accessibilityIdentifier("skill.use")
            }
            if !skill.broken {
                Menu {
                    ForEach(OwnerSkillArchive.Format.allCases, id: \.self) { format in
                        Button(M.skillExport(format)) { export(format) }
                    }
                } label: {
                    Text(M.skillExport)
                }
                .menuStyle(.button)
                .fixedSize()
                .accessibilityIdentifier("skill.export")
            }
        }
        .disabled(store.working.contains(name))
    }

    private func returnsToBundled(_ skill: OwnerSkill) -> Bool {
        skill.origin == .owner && store.details[name]?.hasBundled == true
    }

    private func undoing(_ skill: OwnerSkill) -> some View {
        let detail = store.details[name]
        return Group {
            if returnsToBundled(skill) {
                Button(M.skillReturn(.bundled)) { Task { changeFailed = !(await store.change(skill, .restore)) } }
            }
            if let detail, !detail.versions.isEmpty {
                Button(role: .destructive) { deleting = true } label: {
                    Text(M.delete).foregroundStyle(Color.hmDanger)
                }
                .accessibilityIdentifier("skill.delete")
            }
        }
        .disabled(store.working.contains(name))
    }
}
#endif
