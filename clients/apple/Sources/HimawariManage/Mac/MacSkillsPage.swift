#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacSkillsPage: View {
    let store: SkillsStore
    let opening: HerOpening?
    let talk: (String) -> Void
    var now: () -> Date = Date.init
    @State private var selection: String?

    var body: some View {
        ListAndDetail((store.own + store.bundled).map(\.name), selection: $selection) {
            section(M.skillsYours, store.own)
            section(M.skillsBundled, store.bundled)
        } detail: { name in
            PaneStack { MacSkillDetail(store: store, name: name, talk: talk, now: now) }
        } nothing: {
            nothing
        }
        .toolbar {
            ToolbarSpacer(.flexible)
            ToolbarItem {
                Button { talk(M.skillAddDraft) } label: { Label(M.skillAdd, systemImage: "plus") }
                    .help(M.skillAdd)
                    .accessibilityIdentifier("skills.add")
            }
        }
        .task { await store.load() }
        .onChange(of: opening, initial: true) { _, opening in
            if case .skill(let name) = opening?.target { selection = name }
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
                    ListedRow(skill.name) { ListedTitle(skill.title, detail: note(skill)) }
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

private struct MacSkillDetail: View {
    let store: SkillsStore
    let name: String
    let talk: (String) -> Void
    let now: () -> Date
    @State private var deleting = false
    @State private var changeFailed = false

    var body: some View {
        DetailPane(store.skill(name)?.title ?? "") {
            if let skill = store.skill(name) {
                DetailSections {
                    SkillSections(store: store, skill: skill, now: now, changeFailed: $changeFailed)
                }
                DetailButtons { buttons(skill) }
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
    }

    @ViewBuilder
    private func buttons(_ skill: OwnerSkill) -> some View {
        let detail = store.details[name]
        Group {
            Button(M.skillEdit) { talk(M.skillEditDraft(skill.title)) }
                .accessibilityIdentifier("skill.edit")
            if skill.origin == .owner, detail?.hasBundled == true {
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
