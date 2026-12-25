import HimawariCore
import HimawariDesign
import SwiftUI

struct HerAllowancesPage: View {
    let memory: MemoryStore
    let back: () -> Void
    @State private var failed = false
    @State private var daysFailed = false

    var body: some View {
        SettingsPage(title: M.allowancesTitle) {
            Section {
                if memory.allowances.isEmpty { nothingListed }
                ForEach(memory.allowances) { allowance in
                    AllowanceRow(allowance: allowance) { revoke(allowance) }
                }
            }
            Section {
                if let days = memory.allowanceDays {
                    Picker(M.allowanceDaysTitle, selection: Binding(get: { days }, set: { setDays($0) })) {
                        ForEach(Array(ClientCapabilities.allowanceDays), id: \.self) { value in
                            Text(M.allowanceDaysValue(value)).tag(value)
                        }
                    }
                }
            } footer: {
                Text(M.allowancesFoot).foregroundStyle(Color.hmMuted)
            }
        }
        .task { if case .failed = memory.phase { await memory.load() } }
        .refreshable { await memory.load() }
        .alert(M.revokeFailed, isPresented: $failed) {}
        .alert(M.allowanceDaysFailed, isPresented: $daysFailed) {}
    }

    @ViewBuilder private var nothingListed: some View {
        switch memory.phase {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
        case .failed:
            LoadFailedState(title: M.allowancesLoadFailed) { await memory.load() }
        case .loaded:
            EmptyState(title: M.allowancesEmptyTitle, systemImage: "checkmark.shield", detail: M.allowancesEmpty)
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

    private func revoke(_ allowance: OwnerAllowance) {
        Task {
            do {
                try await memory.revoke(allowance, reason: allowance.title)
            } catch {
                failed = true
            }
        }
    }
}

struct AllowanceRow: View {
    let allowance: OwnerAllowance
    let revoke: () -> Void

    var body: some View {
        HStack(spacing: SL.rowGap) {
                VStack(alignment: .leading, spacing: DesignTokens.Her.rowSubtitleGap) {
                    Text(allowance.title).hmType(SL.rowValue).foregroundStyle(Color.hmText)
                    Text(M.allowanceScope(allowance)).hmType(DesignTokens.TypeScale.caption).foregroundStyle(Color.hmMuted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button(role: .destructive, action: revoke) {
                    Text(M.revoke)
                        .hmType(DesignTokens.TypeScale.rowAction)
                        .foregroundStyle(Color.hmDanger)
                        .frame(minHeight: DesignTokens.Size.minTapTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
        }
    }
}
