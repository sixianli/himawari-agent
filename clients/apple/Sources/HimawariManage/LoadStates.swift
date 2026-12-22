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
