import HimawariCore
import HimawariDesign
import SwiftUI

struct SkillImportPage: View {
    let store: SkillsStore
    let back: () -> Void
    @State private var installFailed = false

    private var package: SkillImportPreview.Package? {
        if case .ready(let package, _) = store.importing { return package }
        return nil
    }

    var body: some View {
        GroupedPage(M.skillImportTitle(package)) {
            if let package {
                skillsSection(package)
                if !package.connections.isEmpty { connectionsSection(package.connections) }
                if !package.leftOut.isEmpty || !package.unreadable.isEmpty { leftOutSection(package) }
            }
        }
        .overlay { state }
        .safeAreaInset(edge: .bottom) {
            if let package { buttons(package) }
        }
        .alert(M.skillInstallFailed, isPresented: $installFailed) {}
    }

    @ViewBuilder
    private var state: some View {
        switch store.importing {
        case .reading:
            ProgressView()
        case .refused(let problem):
            ContentUnavailableView {
                Label(M.skillImportRefused, systemImage: "doc.badge.ellipsis")
            } description: {
                if let problem { Text(problem).foregroundStyle(Color.hmMuted) }
            }
        case .failed:
            LoadFailedState(title: M.skillImportFailed) { await store.previewAgain() }
        case nil:
            EmptyView()
        case .ready:
            EmptyView()
        }
    }

    private func skillsSection(_ package: SkillImportPreview.Package) -> some View {
        Section {
            ForEach(package.skills) { skill in
                NavigationLink(value: HerPage.Page.skillImportSkill(skill.name)) {
                    lines(skill.title, [skill.description, M.skillImportState(skill)].compactMap { $0 })
                }
            }
        } header: {
            header(M.skillImportInside(package.skills.count))
        } footer: {
            Text(package.changesAnything ? M.skillImportNote : M.skillImportNothingNew).foregroundStyle(Color.hmMuted)
        }
    }

    private func connectionsSection(_ connections: [SkillConnection]) -> some View {
        Section {
            ForEach(connections) { connection in
                lines(connection.name, [M.skillImportConnectLater])
            }
        } header: {
            header(M.skillImportConnections)
        }
    }

    private func leftOutSection(_ package: SkillImportPreview.Package) -> some View {
        Section {
            ForEach(Array(package.leftOut.enumerated()), id: \.offset) { _, item in
                Text(M.skillImportLeftOut(item)).foregroundStyle(Color.hmMuted)
            }
            ForEach(Array(package.unreadable.enumerated()), id: \.offset) { _, skill in
                lines(skill.name, [skill.problem])
            }
        } header: {
            header(M.skillImportLeftOut)
        }
    }

    private func buttons(_ package: SkillImportPreview.Package) -> some View {
        HStack {
            Button(action: back) {
                Text(M.cancel).frame(maxWidth: .infinity)
            }
            .prominentButton(.secondary)
            Button { install(package) } label: {
                Text(M.skillImportInstall).frame(maxWidth: .infinity)
            }
            .prominentButton(.bordered)
            .disabled(store.installing || !package.changesAnything)
        }
        .controlSize(.large)
        .padding()
    }

    private func lines(_ title: String, _ details: [String]) -> some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(title)
                .hmType(SL.rowValue)
                .foregroundStyle(Color.hmText)
            ForEach(details, id: \.self) { detail in
                Text(detail)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func header(_ title: String) -> some View {
        Text(title).foregroundStyle(Color.hmMuted)
    }

    private func install(_ package: SkillImportPreview.Package) {
        Task {
            if await store.install(reason: M.skillImportReason(package.title)) {
                back()
            } else {
                installFailed = true
            }
        }
    }
}

struct SkillImportSkillPage: View {
    let store: SkillsStore
    let name: String

    var body: some View {
        let skill = store.importedSkills.first { $0.name == name }
        if let skill, skill.state == .changed {
            SkillChanges(files: skill.changes)
                .pageBackground()
                .navigationTitle(skill.title)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
        } else {
            GroupedPage(skill?.title ?? M.skillFullText) {
                SkillWords(files: skill?.files ?? []) { .skillImportFile(name, $0) }
            }
        }
    }
}

struct SkillImportFilePage: View {
    let store: SkillsStore
    let name: String
    let path: String

    var body: some View {
        SkillFileText(path: path, text: store.importedSkills.first { $0.name == name }?.files.first { $0.path == path }?.text)
    }
}

struct SkillPackagePage: View {
    let store: SkillsStore
    let skill: String
    @State private var changeFailed = false

    var body: some View {
        let package = store.details[skill]?.package
        GroupedPage(package?.title ?? M.skillPackage) {
            if let package {
                Section {
                    ServerSwitch(isOn: members(package).contains(where: \.enabled)) { on in
                        await change(package, enabled: on)
                    } label: {
                        Text(M.skillEnabled)
                    }
                    .disabled(!store.working.isDisjoint(with: package.skills))
                    if let version = package.version {
                        LabeledContent(M.skillPackageVersion) {
                            Text(version).foregroundStyle(Color.hmMuted)
                        }
                    }
                }
                Section {
                    ForEach(members(package)) { member in
                        LabeledContent {
                            if !member.enabled { Text(M.skillOff).foregroundStyle(Color.hmMuted) }
                        } label: {
                            Text(member.title).foregroundStyle(Color.hmText)
                        }
                    }
                } header: {
                    Text(M.skillsTitle).foregroundStyle(Color.hmMuted)
                }
                if !package.connections.isEmpty {
                    Section {
                        ForEach(package.connections) { connection in
                            NavigationLink(value: HerPage.Page.addSkillApp(connection.name, connection.url)) {
                                HerLinkLabel(title: connection.name, value: M.skillImportConnect)
                            }
                        }
                    } header: {
                        Text(M.skillImportConnections).foregroundStyle(Color.hmMuted)
                    }
                }
            }
        }
        .task { if store.details[skill] == nil { await store.loadDetail(skill) } }
        .alert(M.skillChangeFailed, isPresented: $changeFailed) {}
    }

    private func members(_ package: OwnerSkillPackage) -> [OwnerSkill] {
        store.skills.filter { package.skills.contains($0.name) }
    }

    private func change(_ package: OwnerSkillPackage, enabled: Bool) async {
        changeFailed = !(await store.changePackage(package, enabled: enabled, reason: M.skillPackageReason(package.title, enabled: enabled)))
    }
}
