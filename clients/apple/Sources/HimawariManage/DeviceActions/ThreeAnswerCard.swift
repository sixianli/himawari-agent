import HimawariCore
import HimawariDesign
import SwiftUI

struct ThreeAnswerCard: View {
    var place = ConsentPlace.page
    let model: DeviceActionsModel
    let approval: PendingApproval

    var body: some View {
        ConsentFrame(place: place, notice: model.notices[approval.id]?.text) {
            VStack(alignment: .leading, spacing: 4) {
                Text(approval.title)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                    .accessibilityIdentifier(approval.answersId("title"))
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
            ThreeAnswers(model: model, approval: approval)
        }
    }
}

struct ThreeAnswers: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    var answered: () -> Void = {}

    var body: some View {
        if let macApp = approval.display?.macApp {
            MacAppActions(model: model, approval: approval, macApp: macApp, answered: answered)
        } else {
            kept
        }
    }

    private var kept: some View {
        VStack(spacing: 10) {
            Button(ApprovalWords.confirm(approval)) {
                answer { await model.respond(approval, approved: true) }
            }
            .prominentButton()
            .controlSize(.large)
            .buttonSizing(.flexible)
            .accessibilityIdentifier(approval.answersId("confirm"))
            MiddleAnswer(model: model, approval: approval, answered: answered)
                .buttonStyle(.glass)
                .controlSize(.large)
                .buttonSizing(.flexible)
            Button(ApprovalWords.decline(approval)) {
                answer { await model.respond(approval, approved: false) }
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .buttonSizing(.flexible)
            .accessibilityIdentifier(approval.answersId("decline"))
        }
        .disabled(model.busy.contains(approval.id))
    }

    private func answer(_ send: @escaping @MainActor () async -> Bool) {
        Task {
            if await send() { answered() }
        }
    }
}

struct MiddleAnswer: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    var answered: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let macChrome = approval.display?.macChrome, macChrome.isAway {
            if let page = macChrome.page {
                Button(L.text("macChrome.openMyself")) {
                    openURL(page)
                    answer { await model.ownerOpens(approval) }
                }
                .accessibilityIdentifier("macChrome.openMyself")
            }
        } else if approval.display?.macApp == nil, approval.allowanceChoices(days: model.allowanceDays).contains(.always) {
            Button(approval.display?.card?.always ?? L.text("macChrome.always")) {
                answer { await model.respond(approval, approved: true, allowFor: .always) }
            }
            .accessibilityIdentifier(approval.answersId("always"))
        }
    }

    private func answer(_ send: @escaping @MainActor () async -> Bool) {
        Task {
            if await send() { answered() }
        }
    }
}

extension PendingApproval {
    var hasThreeAnswers: Bool { display?.macChrome != nil || display?.macApp != nil || display?.card?.always != nil }

    fileprivate func answersId(_ part: String) -> String {
        "\(display?.macApp != nil ? "macApp" : display?.macChrome != nil ? "macChrome" : "threeAnswers").\(part)"
    }
}
