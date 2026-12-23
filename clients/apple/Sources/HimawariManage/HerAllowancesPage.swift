import HimawariCore
import HimawariDesign
import SwiftUI

struct HerAllowancesPage: View {
    let memory: MemoryStore
    let waiting: DoneActionsStore
    @State private var daysFailed = false

    var body: some View {
        SettingsPage(title: M.allowancesTitle) {
            if memory.allowances.isEmpty {
                Section { nothingListed }
            }
            ForEach(memory.allowanceGroups) { group in
                SettingsGroup(label: M.allowanceTerm(group.term)) {
                    ForEach(group.allowances) { allowance in
                        NavigationLink(value: HerPage.Page.allowance(allowance.id)) {
                            SettingsRow(icon: nil, title: allowance.title, detail: M.allowanceNote(allowance))
                        }
                    }
                }
            }
            if memory.allowanceDays != nil || !waiting.holdChoices.isEmpty {
                beforeActing
            }
        }
        .task {
            if case .failed = memory.phase { await memory.load() }
            if waiting.holdChoices.isEmpty { await waiting.load() }
        }
        .refreshable {
            async let allowances: Void = memory.load()
            async let hold: Void = waiting.load()
            _ = await (allowances, hold)
        }
        .alert(M.allowanceDaysFailed, isPresented: $daysFailed) {}
        .alert(M.allowanceDaysFailed, isPresented: Binding(get: { waiting.failedChange }, set: { waiting.failedChange = $0 })) {}
    }

    @ViewBuilder private var nothingListed: some View {
        switch memory.phase {
        case .loading:
            LoadingState().fillsPage()
        case .failed:
            LoadFailedState(title: M.allowancesLoadFailed) { await memory.load() }
        case .loaded:
            EmptyState(title: M.allowancesEmptyTitle, systemImage: "checkmark.shield", detail: M.allowancesEmpty)
        }
    }

    private var beforeActing: some View {
        Section {
            if let days = memory.allowanceDays {
                Picker(M.allowanceDaysTitle, selection: Binding(get: { days }, set: { setDays($0) })) {
                    ForEach(Array(ClientCapabilities.allowanceDays), id: \.self) { value in
                        Text(M.allowanceDaysValue(value)).tag(value)
                    }
                }
                .tint(Color.hmMuted)
            }
            if !waiting.holdChoices.isEmpty {
                Picker(M.doneActionsHoldLabel, selection: Binding(get: { waiting.holdSeconds }, set: { setHold($0) })) {
                    ForEach(waiting.holdChoices, id: \.self) { seconds in
                        Text(M.doneActionsSeconds(seconds)).tag(seconds)
                    }
                }
                .tint(Color.hmMuted)
                .disabled(waiting.savingHold)
                .accessibilityIdentifier("allowances-hold")
            }
        } header: {
            Text(M.allowancesBeforeActing).foregroundStyle(Color.hmMuted)
        } footer: {
            Text(M.allowancesFoot).foregroundStyle(Color.hmMuted)
        }
    }

    private func setDays(_ days: Int) {
        Task {
            do {
                try await memory.setAllowanceDays(days, reason: M.allowanceDaysTitle)
            } catch {
                daysFailed = true
            }
        }
    }

    private func setHold(_ seconds: Int) {
        Task { await waiting.setHold(seconds) }
    }
}

struct AllowancePage: View {
    let memory: MemoryStore
    let allowanceId: String
    let back: () -> Void
    @State private var kept: OwnerAllowance?
    @State private var revoking = false
    @State private var failed = false

    private var allowance: OwnerAllowance? {
        memory.allowances.first { $0.id == allowanceId } ?? kept
    }

    var body: some View {
        DetailPage(M.allowancesTitle) {
            if let allowance {
                DetailText(M.allowanceSubject, allowance.title)
            }
        } facts: {
            if let allowance {
                DetailFact(M.allowanceHowLong, M.allowanceLasts(allowance))
                if let thread = allowance.threadTitle {
                    DetailFact(M.allowanceTask, thread)
                }
                if let chosen = M.allowanceChosenOn(allowance) {
                    DetailFact(M.allowanceChosen, chosen)
                }
            }
        } actions: {
            if let allowance {
                Button(M.allowanceAskAgain) { revoke(allowance) }
                    .foregroundStyle(Color.hmText)
                    .disabled(revoking)
            }
        }
        .alert(M.revokeFailed, isPresented: $failed) {}
    }

    private func revoke(_ allowance: OwnerAllowance) {
        kept = allowance
        revoking = true
        Task {
            defer { revoking = false }
            do {
                try await memory.revoke(allowance, reason: allowance.title)
                back()
            } catch {
                failed = true
            }
        }
    }
}
