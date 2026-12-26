import HimawariCore
import HimawariDesign
import SwiftUI

struct MacChromeCard: View {
    var place = ConsentPlace.page
    let model: DeviceActionsModel
    let approval: PendingApproval
    let macChrome: PendingApproval.MacChrome

    var body: some View {
        ConsentFrame(place: place, notice: model.notices[approval.id]?.text) {
            VStack(alignment: .leading, spacing: 4) {
                Text(approval.title)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                    .accessibilityIdentifier("macChrome.title")
                if let reason = approval.display?.bodyPreview {
                    Text(reason)
                        .hmType(DesignTokens.TypeScale.secondary)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        } extra: {
            if let card = approval.display?.card { ApprovalCardFacts(card: card) }
        } answers: {
            MacChromeActions(model: model, approval: approval, macChrome: macChrome)
        }
    }
}

struct MacChromeActions: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let macChrome: PendingApproval.MacChrome
    var answered: () -> Void = {}

    var body: some View {
        VStack(spacing: 10) {
            Button(ApprovalWords.confirm(approval)) {
                answer { await model.respond(approval, approved: true) }
            }
            .prominentButton()
            .controlSize(.large)
            .buttonSizing(.flexible)
            .accessibilityIdentifier("macChrome.confirm")
            MacChromeOtherWay(model: model, approval: approval, macChrome: macChrome, answered: answered)
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
            Button(ApprovalWords.decline(approval)) {
                answer { await model.respond(approval, approved: false) }
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .buttonSizing(.flexible)
            .accessibilityIdentifier("macChrome.decline")
        }
        .disabled(model.busy.contains(approval.id))
    }

    private func answer(_ send: @escaping @MainActor () async -> Bool) {
        Task {
            if await send() { answered() }
        }
    }
}

struct MacChromeOtherWay: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let macChrome: PendingApproval.MacChrome
    var answered: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        if macChrome.isAway {
            if let page = macChrome.page {
                Button(L.text("macChrome.openMyself")) {
                    openURL(page)
                    answer { await model.ownerOpens(approval) }
                }
                .accessibilityIdentifier("macChrome.openMyself")
            }
        } else if approval.allowanceChoices(days: model.allowanceDays).contains(.always) {
            Button(L.text("macChrome.always")) {
                answer { await model.respond(approval, approved: true, allowFor: .always) }
            }
            .accessibilityIdentifier("macChrome.always")
        }
    }

    private func answer(_ send: @escaping @MainActor () async -> Bool) {
        Task {
            if await send() { answered() }
        }
    }
}
