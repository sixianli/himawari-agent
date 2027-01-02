import HimawariCore
import HimawariDesign
import HimawariListenUI
import SwiftUI
#if os(iOS)
import UIKit
#endif

public struct ListenEntrySheet: View {
    private let controller: ListeningController
    private let dismiss: () -> Void
    @State private var started = false
    @State private var starting = false
    @Environment(\.openURL) private var openURL

    public init(controller: ListeningController, dismiss: @escaping () -> Void) {
        self.controller = controller
        self.dismiss = dismiss
    }

    public var body: some View {
        Group {
            if started {
                VoiceprintEnrollScreen(controller: controller, dismiss: dismiss)
            } else {
                ListenIntroView(starting: starting, failure: controller.startFailure, onStart: start, onLater: dismiss) {
                    openListenSettings(openURL)
                }
            }
        }
    }

    private func start() {
        starting = true
        Task {
            defer { starting = false }
            await controller.start()
            guard controller.isListening else { return }
            if controller.hasVoiceprint {
                dismiss()
            } else {
                started = true
            }
        }
    }
}

public struct VoiceprintEnrollScreen: View {
    private let controller: ListeningController
    private let dismiss: () -> Void
    @Environment(\.openURL) private var openURL

    public init(controller: ListeningController, dismiss: @escaping () -> Void) {
        self.controller = controller
        self.dismiss = dismiss
    }

    public var body: some View {
        Group {
            switch controller.enrollment {
            case let .recording(progress):
                VoiceprintEnrollView(progress: progress, onClose: close, onLater: close)
            case let .failed(failure):
                VoiceprintEnrollStatusView(status: .failed(failure), onClose: close, onRetry: begin) { openListenSettings(openURL) }
            case .preparing, .idle:
                VoiceprintEnrollStatusView(status: .preparing, onClose: close, onRetry: begin) { openListenSettings(openURL) }
            }
        }
        .task {
            if controller.enrollment == .idle, !controller.hasVoiceprint {
                await controller.beginEnrollment()
            }
        }
        .onChange(of: controller.hasVoiceprint) { _, has in
            if has { dismiss() }
        }
        .onDisappear { controller.skipEnrollment() }
    }

    private func begin() {
        Task { await controller.beginEnrollment() }
    }

    private func close() {
        controller.skipEnrollment()
        dismiss()
    }
}

@MainActor
private func openListenSettings(_ openURL: OpenURLAction) {
    #if os(iOS)
    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    #endif
}
