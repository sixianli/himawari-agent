#if os(macOS)
import HimawariDesign
import SwiftUI

struct MacSoftwareTrialView: View {
    let trial: MacSoftwareTrialRun
    @State private var typed = ""
    @FocusState private var typing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Mac.checklistGap) {
            Text(headline)
                .hmType(DesignTokens.TypeScale.macChecklistTitle)
                .foregroundStyle(Color.hmText)
            TextEditor(text: $typed)
                .hmType(DesignTokens.TypeScale.macRow)
                .scrollContentBackground(.hidden)
                .focused($typing)
                .accessibilityLabel(L.text("trial.typeHere"))
            if trial.phase == .ready {
                Button(L.text("trial.start")) {
                    typing = true
                    Task { await trial.run(simulatingTyping: false) }
                }
                .buttonStyle(.glass)
                .controlSize(.large)
            }
        }
        .padding(DesignTokens.Mac.checklistPadding)
        .frame(width: DesignTokens.Mac.settingsWidth, height: DesignTokens.Mac.settingsHeight)
        .background(Color.hmBackground)
        .onAppear { typing = true }
    }

    private var headline: String {
        switch trial.phase {
        case .ready: L.text("trial.ready")
        case let .waitingForGrant(app): L.format("trial.waiting", app)
        case let .working(app): L.format("trial.working", app)
        case let .waitingForPause(app): L.format("trial.pause", app)
        case .done: L.text("trial.done")
        case .stopped: L.text("trial.stopped")
        }
    }
}
#endif
