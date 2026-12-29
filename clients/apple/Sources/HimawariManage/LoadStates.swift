import HimawariDesign
import SwiftUI

public enum ReadPhase: Equatable, Sendable {
    case loading
    case loaded
    case failed

    func and(_ other: ReadPhase) -> ReadPhase {
        if self == .failed || other == .failed { return .failed }
        return self == .loaded && other == .loaded ? .loaded : .loading
    }

    mutating func finish(_ read: Bool) {
        if read {
            self = .loaded
        } else if self != .loaded, !Task.isCancelled {
            self = .failed
        }
    }

    mutating func tryAgain() {
        if self == .failed { self = .loading }
    }
}

struct EmptyState: View {
    let title: String
    let systemImage: String
    var detail: String? = nil

    var body: some View {
        ContentUnavailableView {
            Label(wholeTitle: title, systemImage: systemImage)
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
            Label(wholeTitle: title, systemImage: "exclamationmark.icloud")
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
