import HimawariDesign
import SwiftUI

struct EmptyState: View {
    let title: String
    let systemImage: String
    var detail: String? = nil

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            if let detail {
                Text(detail)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct LoadFailedState: View {
    let title: String
    let retry: () async -> Void

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "exclamationmark.icloud")
        } actions: {
            Button(M.tryAgain) { Task { await retry() } }
                .buttonStyle(.bordered)
        }
    }
}

struct LoadingState: View {
    var body: some View {
        ProgressView().controlSize(.large)
    }
}

extension View {
    func fillsPage() -> some View {
        frame(maxWidth: .infinity, minHeight: DesignTokens.Size.emptyMinHeight)
            .outsideRowCard()
    }
}
