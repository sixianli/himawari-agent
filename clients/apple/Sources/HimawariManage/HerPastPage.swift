import HimawariCore
import HimawariDesign
import SwiftUI

struct HerPastPage: View {
    let workspace: HerWorkspace
    let doors: HerDoors
    @State private var part: HerPast

    init(workspace: HerWorkspace, doors: HerDoors, part: HerPast) {
        self.workspace = workspace
        self.doors = doors
        _part = State(initialValue: part)
    }

    var body: some View {
        GroupedPage(M.pastTitle) {
            Section {
                SegmentPicker(selection: $part, options: [(.matters, M.pastMatters), (.changes, M.pastChanges)])
                    .outsideRowCard()
            }
            switch part {
            case .matters: matters
            case .changes: DoneActionSections(store: workspace.doneActions, files: workspace.files)
            }
        }
        .refreshable { await load() }
        .task { await load() }
        .task(id: doors.work?.roundRuns()) {
            guard let work = doors.work else { return }
            await work.loadRounds(work.roundRuns())
        }
        .doneActionChangeAlert(workspace.doneActions)
    }

    @ViewBuilder
    private var matters: some View {
        doors.work?.rounds()
        Section {
            if !workspace.owed.past.isEmpty {
                NavigationLink(value: HerPage.Page.owedPast) { HerLinkLabel(title: M.owedPastTitle) }
            }
            if doors.actions != nil {
                NavigationLink(value: HerPage.Page.handledApprovals) { HerLinkLabel(title: M.handledApprovals) }
            }
        }
    }

    private func load() async {
        async let changes: Void = workspace.doneActions.load()
        async let owed: Void = workspace.owed.load()
        _ = await (changes, owed)
    }
}
