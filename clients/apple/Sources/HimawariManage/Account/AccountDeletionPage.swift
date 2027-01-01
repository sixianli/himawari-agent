import HimawariCore
import HimawariDesign
import SwiftUI

struct AccountDeletionPage: View {
    @Bindable var store: AccountDeletionStore
    let closed: (String) -> Void

    var body: some View {
        SettingsPage(title: M.deleteAccount) {
            switch store.phase {
            case .loading:
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .outsideRowCard()
            case .unreachable:
                LoadFailedState(title: M.deleteAccountUnreachable) { await store.reload() }
                    .outsideRowCard()
            case .ready(let dates):
                explained(dates)
            }
        }
        .disabled(store.working)
        .task { await store.load() }
        .alert(M.actionFailed, isPresented: $store.failed) {}
    }

    @ViewBuilder private func explained(_ dates: AccountDeletionStore.Dates) -> some View {
        VStack(alignment: .leading, spacing: SL.rowGap) {
            Text(M.deleteAccountWhat)
            Text(M.deleteAccountWhen(dates.eraseAt))
            Text(dates.lockedBackupsGoneAt.map(M.lockedBackupsStay) ?? M.backupsGoToo)
        }
        .hmType(DesignTokens.TypeScale.body)
        .foregroundStyle(Color.hmText)
        .padding(.horizontal, SL.groupLabelPadding)
        .outsideRowCard()
        Section {
            NavigationLink(value: HerPage.Page.exportData) {
                HerLinkLabel(title: M.exportFirst)
            }
        } footer: {
            Text(M.deleteAccountLimits).foregroundStyle(Color.hmMuted)
        }
        DestructiveRow(title: M.deleteAccount) {
            Task {
                if let eraseAt = await store.close(reason: M.deleteAccount) { closed(eraseAt) }
            }
        }
    }
}
