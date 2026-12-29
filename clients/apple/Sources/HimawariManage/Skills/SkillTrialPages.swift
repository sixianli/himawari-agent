import HimawariCore
import HimawariDesign
import SwiftUI

struct SkillTrialPage: View {
    let store: SkillsStore
    let name: String
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GroupedPage(M.skillTrial) {
            if let trial = store.details[name]?.trial, !trial.checks.isEmpty {
                Section {
                    if typeSize.isAccessibilitySize {
                        Text(M.skillTrialCheck)
                            .hmType(DesignTokens.TypeScale.caption)
                            .foregroundStyle(Color.hmMuted)
                        ForEach(Array(trial.checks.enumerated()), id: \.offset) { _, check in
                            stacked(check)
                        }
                    } else {
                        table(trial)
                    }
                } header: {
                    Text(M.skillTrialHeader).foregroundStyle(Color.hmMuted)
                } footer: {
                    Text(M.skillTrialNote(tasks: tasks)).foregroundStyle(Color.hmMuted)
                }
                Section {
                    NavigationLink(value: HerPage.Page.skillTrialWork(name)) { HerLinkLabel(title: M.skillTrialSeeWork) }
                }
            }
        }
        .task { if store.details[name] == nil { await store.loadDetail(name) } }
        .refreshable { await store.loadDetail(name) }
    }

    @ViewBuilder
    private func table(_ trial: OwnerSkillTrial) -> some View {
        let compared = trial.score?.candidate != nil
        columns(compared: compared) {
            Text(M.skillTrialCheck)
        } with: {
            Text(M.skillTrialWith)
        } without: {
            Text(M.skillTrialWithout)
        }
        .hmType(DesignTokens.TypeScale.caption)
        .foregroundStyle(Color.hmMuted)
        .accessibilityHidden(true)
        ForEach(Array(trial.checks.enumerated()), id: \.offset) { _, check in
            columns(compared: compared) {
                Text(check.text)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
            } with: {
                count(check.candidate ?? 0, of: check.tasks)
            } without: {
                count(check.baseline, of: check.tasks)
            }
            .hmType(SL.rowValue)
            .spoken(check)
        }
    }

    private func columns(
        compared: Bool,
        @ViewBuilder check: () -> some View,
        @ViewBuilder with: () -> some View,
        @ViewBuilder without: () -> some View
    ) -> some View {
        HStack(spacing: DesignTokens.Size.pagePaddingX) {
            check().frame(maxWidth: .infinity, alignment: .leading)
            if compared { column(with()) }
            column(without())
        }
    }

    private func column(_ content: some View) -> some View {
        ZStack(alignment: .trailing) {
            Group {
                Text(M.skillTrialWith)
                Text(M.skillTrialWithout)
            }
            .hmType(DesignTokens.TypeScale.caption)
            .hidden()
            Text(M.skillTrialCount(tasks, of: tasks)).monospacedDigit().hmType(SL.rowValue).hidden()
            content
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private var tasks: Int { store.details[name]?.trial?.checks.map(\.tasks).max() ?? 0 }

    private func count(_ done: Int, of tasks: Int) -> some View {
        Text(M.skillTrialCount(done, of: tasks))
            .monospacedDigit()
            .foregroundStyle(done == tasks ? Color.hmText : Color.hmDanger)
    }

    private func stacked(_ check: OwnerSkillTrial.Check) -> some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(check.text)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
            if let candidate = check.candidate {
                LabeledContent(M.skillTrialWith) { count(candidate, of: check.tasks) }
            }
            LabeledContent(M.skillTrialWithout) { count(check.baseline, of: check.tasks) }
        }
        .spoken(check)
    }
}

private extension View {
    func spoken(_ check: OwnerSkillTrial.Check) -> some View {
        accessibilityElement(children: .ignore)
            .accessibilityLabel(M.skillTrialSpoken(check))
    }
}

struct SkillTrialWorkPage: View {
    private enum Side: Hashable {
        case with, without
    }

    let store: SkillsStore
    let name: String
    @State private var work: OwnerSkillTrialWork?
    @State private var failed = false
    @State private var side = Side.with

    var body: some View {
        GroupedPage(M.skillTrialSeeWork) {
            if let work, !work.tasks.isEmpty {
                Section {
                    Picker(M.skillTrialSeeWork, selection: $side) {
                        Text(M.skillTrialWith).tag(Side.with)
                        Text(M.skillTrialWithout).tag(Side.without)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                .listRowBackground(Color.clear)
                ForEach(Array(work.tasks.enumerated()), id: \.offset) { _, task in
                    section(task)
                }
            }
        }
        .overlay { loadState }
        .task { await load() }
        .refreshable { await load() }
    }

    @ViewBuilder
    private var loadState: some View {
        if let work {
            if work.tasks.isEmpty { EmptyState(title: M.skillTrialNoWork, systemImage: "doc") }
        } else if failed {
            LoadFailedState(title: M.skillsLoadFailed) { await load() }
        } else {
            ProgressView()
        }
    }

    private func section(_ task: OwnerSkillTrialWork.Task) -> some View {
        Section {
            if let made = side == .with ? task.candidate : task.baseline {
                if let conclusion = made.conclusion { words(conclusion) }
                ForEach(made.files) { file in
                    DisclosureGroup {
                        if let text = file.text {
                            Text(text)
                                .font(.footnote.monospaced())
                                .foregroundStyle(Color.hmText)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        } else {
                            Text(M.skillTrialFileHidden).foregroundStyle(Color.hmMuted)
                        }
                    } label: {
                        Text(file.path)
                            .accessibilityLabel(M.fileSpoken(file.path))
                    }
                }
                ForEach(Array(made.checks.enumerated()), id: \.offset) { _, check in
                    row(check)
                }
            } else {
                Text(M.skillTrialSideMissing).foregroundStyle(Color.hmMuted)
            }
        } header: {
            Text(task.objective).foregroundStyle(Color.hmMuted)
        }
    }

    private func words(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(Color.hmText)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }

    private func row(_ check: OwnerSkillTrialWork.Check) -> some View {
        LabeledContent {
            Text(M.skillTrialOutcome(check.outcome))
                .foregroundStyle(check.outcome == .failed ? Color.hmDanger : Color.hmMuted)
        } label: {
            VStack(alignment: .leading, spacing: SL.rowTextGap) {
                Text(check.text)
                    .hmType(SL.rowValue)
                    .foregroundStyle(Color.hmText)
                    .fixedSize(horizontal: false, vertical: true)
                if !check.reason.isEmpty {
                    Text(check.reason)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func load() async {
        failed = false
        do {
            work = try await store.trial(name)
        } catch {
            failed = work == nil
        }
    }
}
