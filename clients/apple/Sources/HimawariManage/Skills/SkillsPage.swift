import HimawariCore
import HimawariDesign
import SwiftUI

struct SkillPages: View {
    let store: SkillsStore
    let page: HerPage.Page
    let talk: (String) -> Void
    let open: (HerPage.Page) -> Void
    let back: () -> Void

    var body: some View {
        let _ = PageBuilds.add("SkillPages body \(page)")
        switch page {
        case .skills: SkillsPage(store: store, talk: talk, openImport: { open(.skillImport) })
        case .skill(let name): SkillDetailPage(store: store, name: name, talk: talk, back: back)
        case .skillText(let name): SkillTextPage(store: store, name: name)
        case .skillFile(let name, let path): SkillFilePage(store: store, name: name, path: path)
        case .skillVersions(let name): SkillVersionsPage(store: store, name: name)
        case .skillVersion(let name, let version): SkillDiffPage(store: store, name: name, version: version)
        case .skillTrial(let name): SkillTrialPage(store: store, name: name)
        case .skillTrialWork(let name): SkillTrialWorkPage(store: store, name: name)
        case .skillImport: SkillImportPage(store: store, back: back)
        case .skillImportSkill(let name): SkillImportSkillPage(store: store, name: name)
        case .skillImportFile(let name, let path): SkillImportFilePage(store: store, name: name, path: path)
        case .skillPackage(let skill): SkillPackagePage(store: store, skill: skill)
        default: EmptyView()
        }
    }
}

struct SkillsPage: View {
    let store: SkillsStore
    let talk: (String) -> Void
    let openImport: () -> Void
    @State private var picking = false

    var body: some View {
        let _ = PageBuilds.add("SkillsPage body")
        GroupedPage(M.skillsTitle) {
            section(M.skillsYours, store.own)
            section(M.skillsBundled, store.bundled)
        }
        .overlay {
            if store.skills.isEmpty, store.phase == .failed {
                LoadFailedState(title: M.skillsLoadFailed) { await store.load() }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(M.skillAdd) { talk(M.skillAddDraft) }
                    Button(M.skillInstall) { picking = true }
                } label: {
                    Label(M.skillAddMenu, systemImage: "plus")
                }
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: SkillImportPage.readable) { result in
            guard case .success(let url) = result else { return }
            openImport()
            Task { await store.preview(url) }
        }
    }

    @ViewBuilder
    private func section(_ title: String, _ skills: [OwnerSkill]) -> some View {
        if !skills.isEmpty {
            Section {
                ForEach(skills) { skill in
                    NavigationLink(value: HerPage.Page.skill(skill.name)) { SkillRow(skill: skill) }
                }
            } header: {
                Text(title).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

private struct SkillRow: View {
    let skill: OwnerSkill

    var body: some View {
        LabeledContent {
            if skill.broken {
                Text(M.skillBroken).foregroundStyle(Color.hmDanger)
            } else if !skill.enabled {
                Text(M.skillOff).foregroundStyle(Color.hmMuted)
            }
        } label: {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(skill.title)
                    .hmType(SL.rowValue)
                    .foregroundStyle(skill.enabled ? Color.hmText : Color.hmMuted)
                Text(skill.description)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct SkillDetailPage: View {
    let store: SkillsStore
    let name: String
    let talk: (String) -> Void
    let back: () -> Void
    var now: () -> Date = Date.init
    @State private var deleting = false
    @State private var exportFailed = false
    @State private var choosingFormat = false
    @State private var changeFailed = false

    var body: some View {
        let detail = store.details[name]
        GroupedPage(store.skill(name)?.title ?? "detail without title") {
            if let skill = store.skill(name) {
                SkillSections(store: store, skill: skill, talk: talk, now: now, changeFailed: $changeFailed)
                changeSection(skill, detail)
                if let detail, !detail.versions.isEmpty {
                    DestructiveRow(title: M.delete) { deleting = true }
                        .disabled(store.working.contains(name))
                }
            }
        }
        .overlay { SkillLoadState(store: store, name: name) }
        .task { await store.loadDetail(name) }
        .refreshable { await store.loadDetail(name) }
        .modifier(SkillQuestions(store: store, name: name, deleting: $deleting, changeFailed: $changeFailed, deleted: back))
        .alert(M.skillExportFailed, isPresented: $exportFailed) {}
    }

    private func export(_ format: OwnerSkillArchive.Format) {
        Task {
            guard let file = await store.export(name, as: format) else {
                exportFailed = true
                return
            }
            SystemShare.present([file])
        }
    }

    private func changeSection(_ skill: OwnerSkill, _ detail: OwnerSkillDetail?) -> some View {
        Section {
            Button(M.skillEdit) { talk(M.skillEditDraft(skill.title)) }
                .foregroundStyle(Color.hmText)
            if !skill.broken {
                Button(M.skillExport) { choosingFormat = true }
                    .foregroundStyle(Color.hmText)
                    .confirmationDialog(M.skillExport, isPresented: $choosingFormat) {
                        ForEach(OwnerSkillArchive.Format.allCases, id: \.self) { format in
                            Button(M.skillExport(format)) { export(format) }
                        }
                    }
            }
            if skill.origin == .owner, detail?.hasBundled == true {
                Button(M.skillReturn(.bundled)) { Task { changeFailed = !(await store.change(skill, .restore)) } }
                    .foregroundStyle(Color.hmText)
            }
        } footer: {
            if skill.origin == .bundled { Text(M.skillBundledNote).foregroundStyle(Color.hmMuted) }
        }
        .disabled(store.working.contains(name))
    }
}

struct SkillLoadState: View {
    let store: SkillsStore
    let name: String

    var body: some View {
        if store.failedDetails.contains(name), store.details[name] == nil {
            LoadFailedState(title: M.skillsLoadFailed) { await store.loadDetail(name) }
        } else if store.skill(name) == nil {
            ProgressView()
        }
    }
}

struct SkillQuestions: ViewModifier {
    let store: SkillsStore
    let name: String
    @Binding var deleting: Bool
    @Binding var changeFailed: Bool
    let deleted: () -> Void

    func body(content: Content) -> some View {
        content
            .confirmationDialog(store.skill(name)?.title ?? "", isPresented: $deleting, titleVisibility: .visible) {
                Button(M.delete, role: .destructive) { delete() }
            } message: {
                Text(store.details[name]?.hasBundled == true ? M.skillDeleteOverBundledWarning : M.skillDeleteWarning)
            }
            .alert(M.skillChangeFailed, isPresented: $changeFailed) {}
    }

    private func delete() {
        guard let skill = store.skill(name) else { return }
        Task {
            let done = await store.change(skill, .delete)
            changeFailed = !done
            if done, store.skill(name) == nil { deleted() }
        }
    }
}

struct SkillSections: View {
    let store: SkillsStore
    let skill: OwnerSkill
    let talk: (String) -> Void
    var now: () -> Date = Date.init
    @Binding var changeFailed: Bool

    var body: some View {
        Section {
            ServerSwitch(isOn: skill.enabled) { on in
                changeFailed = !(await store.change(skill, on ? .enable : .disable))
            } label: {
                Text(M.skillEnabled)
            }
            #if os(iOS)
            if let named = NamedSkill(skill) {
                Button(M.skillNameInChat) { talk(NamedSkill.compose(named, text: "")) }
                    .foregroundStyle(Color.hmText)
            }
            #endif
        } footer: {
            if skill.broken { Text(M.skillBrokenDetail).foregroundStyle(Color.hmMuted) }
        }
        words(M.skillWhen, [skill.description])
        if let detail = store.details[skill.name] {
            if !detail.quotes.isEmpty {
                words(M.skillLearned(detail.quotes.count), detail.quotes.map(\.text))
            }
            if skill.origin == .owner {
                Section {
                    if let trial = detail.trial { trialRow(trial) }
                    LabeledContent(M.skillReads) {
                        Text(M.skillReads(detail.reads, last: detail.lastReadAt, now: now())).foregroundStyle(Color.hmMuted)
                    }
                } header: {
                    header(M.skillUse)
                }
            }
            content(detail)
        }
    }

    @ViewBuilder
    private func trialRow(_ trial: OwnerSkillTrial) -> some View {
        let label = VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(M.skillTrial)
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
            Text(M.skillTrialSummary(trial))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        if trial.checks.isEmpty {
            label
        } else {
            SkillLink(store: store, page: .skillTrial(skill.name)) { label }
        }
    }

    private func words(_ title: String, _ words: [String]) -> some View {
        Section {
            ForEach(Array(words.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        } header: {
            header(title)
        }
    }

    @ViewBuilder
    private func content(_ detail: OwnerSkillDetail) -> some View {
        if skill.origin == .owner || !detail.versions.isEmpty {
            Section {
                if skill.origin == .owner, detail.body != nil {
                    SkillLink(store: store, page: .skillText(skill.name)) { HerLinkLabel(title: M.skillFullText) }
                }
                SkillLink(store: store, page: .skillVersions(skill.name)) {
                    HerLinkLabel(title: M.skillVersions, value: skill.version.map(M.fileVersion))
                }
                if let package = detail.package {
                    SkillLink(store: store, page: .skillPackage(skill.name)) {
                        HerLinkLabel(title: M.skillPackage, value: package.title)
                    }
                }
            }
        }
    }

    private func header(_ title: String) -> some View {
        Text(title).foregroundStyle(Color.hmMuted)
    }
}

struct SkillLink<Label: View>: View {
    let store: SkillsStore
    let page: HerPage.Page
    @ViewBuilder let label: Label

    var body: some View {
        #if os(macOS)
        PageLink { SkillPages(store: store, page: page, talk: { _ in }, open: { _ in }, back: {}) } label: { label }
        #else
        NavigationLink(value: page) { label }
        #endif
    }
}

struct SkillTextPage: View {
    let store: SkillsStore
    let name: String

    var body: some View {
        GroupedPage(M.skillFullText) {
            SkillWords(store: store, files: store.details[name]?.files ?? []) { .skillFile(name, $0) }
        }
        .task { if store.details[name] == nil { await store.loadDetail(name) } }
    }
}

struct SkillWords: View {
    let store: SkillsStore
    let files: [OwnerSkillDetail.File]
    let page: (String) -> HerPage.Page

    var body: some View {
        let others = files.filter { $0.path != OwnerSkillDetail.File.bodyPath }
        if let text = files.first(where: { $0.path == OwnerSkillDetail.File.bodyPath })?.text {
            Section {
                Text(text)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        if !others.isEmpty {
            Section {
                ForEach(others) { file in
                    SkillLink(store: store, page: page(file.path)) { HerLinkLabel(title: file.path) }
                }
            } header: {
                Text(M.skillFiles).foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct SkillFilePage: View {
    let store: SkillsStore
    let name: String
    let path: String

    var body: some View {
        SkillFileText(path: path, text: store.details[name]?.files.first { $0.path == path }?.text)
    }
}

struct SkillFileText: View {
    let path: String
    let text: String?

    var body: some View {
        GroupedPage((path as NSString).lastPathComponent) {
            if let text {
                ContentSections(nil, text: text, alwaysOffersRaw: true) {
                    Text(text)
                        .font(.footnote.monospaced())
                        .foregroundStyle(Color.hmText)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
        }
        .overlay {
            if text == nil { EmptyState(title: M.skillFileNotText, systemImage: "doc") }
        }
    }
}

struct SkillVersionsPage: View {
    let store: SkillsStore
    let name: String
    var now: () -> Date = Date.init

    var body: some View {
        GroupedPage(M.skillVersions) {
            Section {
                ForEach(store.details[name]?.versions ?? []) { version in
                    SkillLink(store: store, page: .skillVersion(name, version.version)) {
                        LabeledContent {
                            if version.current { Text(M.skillVersionCurrent).foregroundStyle(Color.hmMuted) }
                        } label: {
                            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                                Text(M.fileVersion(version.version))
                                    .hmType(SL.rowValue)
                                    .foregroundStyle(Color.hmText)
                                Text(M.skillVersionReason(version, now: now()))
                                    .hmType(DesignTokens.TypeScale.caption)
                                    .foregroundStyle(Color.hmMuted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
            }
        }
        .task { if store.details[name] == nil { await store.loadDetail(name) } }
    }
}

struct SkillDiffPage: View {
    let store: SkillsStore
    let name: String
    let version: Int
    @State private var diff: OwnerSkillDiff?
    @State private var failed = false
    @State private var changeFailed = false

    var body: some View {
        Group {
            if let diff {
                SkillChanges(files: diff.files)
            } else if failed {
                LoadFailedState(title: M.diffLoadFailed) { await load() }
                    .frame(maxHeight: .infinity)
            } else {
                ProgressView()
                    .frame(maxHeight: .infinity)
            }
        }
        .safeAreaInset(edge: .bottom) { returnButton }
        .pageBackground()
        .navigationTitle(M.skillDiffTitle(version))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await load() }
        .alert(M.skillChangeFailed, isPresented: $changeFailed) {}
    }

    @ViewBuilder
    private var returnButton: some View {
        if let detail = store.details[name], let target = SkillReturn.offered(viewing: version, detail: detail) {
            Button { restore(target) } label: {
                Text(M.skillReturn(target)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(store.working.contains(name))
            .padding()
        }
    }

    private func load() async {
        failed = false
        if store.details[name] == nil { await store.loadDetail(name) }
        do {
            diff = try await store.diff(name, version: version)
        } catch {
            failed = true
        }
    }

    private func restore(_ target: SkillReturn) {
        let reason = M.skillReason(.restore, store.skill(name)?.title ?? name)
        let version: Int? = switch target {
        case .version(let version): version
        case .bundled: nil
        }
        Task { changeFailed = !(await store.change(name, .restore, version: version, reason: reason)) }
    }
}

struct SkillChanges: View {
    let files: [OwnerSkillDiff.File]
    @State private var shownPath = OwnerSkillDetail.File.bodyPath
    @State private var expanded: Set<Int> = []

    private var shown: OwnerSkillDiff.File? {
        files.first { $0.path == shownPath } ?? files.first
    }

    var body: some View {
        VStack(spacing: 0) {
            if files.count > 1 {
                Picker(M.skillFiles, selection: Binding(get: { shown?.path ?? shownPath }, set: { path in
                    shownPath = path
                    expanded = []
                })) {
                    ForEach(files) { file in
                        Text(file.path == OwnerSkillDetail.File.bodyPath ? M.skillBody : file.path).tag(file.path)
                    }
                }
                .pickerStyle(.menu)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            content
        }
    }

    @ViewBuilder
    private var content: some View {
        if let shown {
            switch shown.kind {
            case .lines:
                DiffLinesList(
                    rows: shown.rows(expanded: expanded),
                    lineCount: max(shown.beforeLineCount, shown.afterLineCount),
                    added: shown.added,
                    removed: shown.removed
                ) { id in expanded.insert(id) }
            case .tooLarge:
                EmptyState(title: M.diffTooLarge, systemImage: "doc.text.magnifyingglass")
                    .frame(maxHeight: .infinity)
            case .sideBySide:
                EmptyState(title: M.skillFileNotText, systemImage: "doc.text.magnifyingglass")
                    .frame(maxHeight: .infinity)
            case .unavailable:
                EmptyState(title: M.diffUnavailable, systemImage: "doc.text.magnifyingglass")
                    .frame(maxHeight: .infinity)
            }
        } else {
            EmptyState(title: M.diffNothing, systemImage: "equal")
                .frame(maxHeight: .infinity)
        }
    }
}
