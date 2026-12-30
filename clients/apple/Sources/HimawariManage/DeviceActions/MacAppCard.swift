import HimawariCore
import HimawariDesign
import SwiftUI

public struct MacAppKeeper {
    let canKeep: @MainActor (PendingApproval.MacApp) -> Bool
    let keep: @MainActor (PendingApproval.MacApp) -> Void

    public init(canKeep: @escaping @MainActor (PendingApproval.MacApp) -> Bool, keep: @escaping @MainActor (PendingApproval.MacApp) -> Void) {
        self.canKeep = canKeep
        self.keep = keep
    }
}

enum MacAppChoice: Equatable {
    case here
    case onThatMac
    case onceOnly
}

struct MacAppActions: View {
    let model: DeviceActionsModel
    let approval: PendingApproval
    let macApp: PendingApproval.MacApp
    var answered: () -> Void = {}

    var body: some View {
        VStack(spacing: 10) {
            switch model.choice(for: macApp) {
            case .here:
                Button(L.text("macApp.always")) { answer { await model.alwaysUse(macApp, answering: approval) } }
                    .prominentButton()
                    .accessibilityIdentifier("macApp.always")
                once.buttonStyle(.glass)
            case .onThatMac:
                MacAppElsewhereNote()
                once.prominentButton()
            case .onceOnly:
                once.prominentButton()
            }
            Button(ApprovalWords.decline(approval)) { answer { await model.respond(approval, approved: false) } }
                .buttonStyle(.glass)
                .accessibilityIdentifier("macApp.decline")
        }
        .controlSize(.large)
        .buttonSizing(.flexible)
        .disabled(model.busy.contains(approval.id))
    }

    private var once: some View {
        Button(ApprovalWords.confirm(approval)) { answer { await model.respond(approval, approved: true) } }
            .accessibilityIdentifier("macApp.once")
    }

    private func answer(_ send: @escaping @MainActor () async -> Bool) {
        Task {
            if await send() { answered() }
        }
    }
}

struct MacAppElsewhereNote: View {
    var body: some View {
        Text(L.text("macApp.elsewhere"))
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("macApp.elsewhere")
    }
}
