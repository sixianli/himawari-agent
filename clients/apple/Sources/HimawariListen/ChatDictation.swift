#if os(iOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariChat
import HimawariCore
import HimawariListenEngine

@MainActor
public final class ChatDictation: ChatVoiceInput {
    private var capture: AudioCapture?
    private var pipeline: SpeechPipeline?
    private var feeding: Task<Void, Never>?
    private var settled = ""
    private var pending = ""
    private var onText: (@MainActor (String) -> Void)?
    private var generation = 0
    private var recentLevels: [Double] = []

    private let makeRoom: @MainActor () async -> Void
    private let giveRoomBack: @MainActor () async -> Void
    private var hasRoom = false

    public init(makeRoom: @escaping @MainActor () async -> Void = {}, giveRoomBack: @escaping @MainActor () async -> Void = {}) {
        self.makeRoom = makeRoom
        self.giveRoomBack = giveRoomBack
    }

    private var current: String { settled + pending }

    public func levels() -> [Double] { recentLevels }

    public func start(onText: @escaping @MainActor (String) -> Void) async throws {
        await cancel()
        generation += 1
        let started = generation
        guard await AVAudioApplication.requestRecordPermission() else { throw ChatVoiceProblem.microphoneDenied }
        hasRoom = true
        await makeRoom()
        guard started == generation else { return }
        settled = ""
        pending = ""
        self.onText = onText
        let capture = AudioCapture()
        var made: SpeechPipeline?
        do {
            try capture.configureSession()
            let locale = Locale(identifier: Locale.preferredLanguages.first ?? "zh-Hans")
            let pipeline = try await SpeechPipeline.make(preferred: locale, sensitivity: .medium, engine: .dictation)
            made = pipeline
            guard started == generation else {
                capture.stop(deactivate: true)
                return
            }
            try await pipeline.start { [weak self] piece in
                await self?.receive(piece, generation: started)
            }
            guard started == generation else {
                capture.stop(deactivate: true)
                await pipeline.cancel()
                return
            }
            try capture.start()
            self.capture = capture
            self.pipeline = pipeline
            feeding = Task { [weak self] in
                for await captured in capture.buffers {
                    pipeline.feed(captured.buffer)
                    self?.measure(captured.buffer)
                }
            }
        } catch {
            capture.stop(deactivate: true)
            await made?.cancel()
            guard started == generation else { return }
            await cancel()
            throw error
        }
    }

    private func measure(_ buffer: AVAudioPCMBuffer) {
        guard let decibels = AudioCapture.dbfs(buffer) else { return }
        recentLevels = VoiceLevel.lastFour(recentLevels + [VoiceLevel.share(decibels: decibels)])
    }

    private func receive(_ piece: TranscriptPiece, generation started: Int) {
        guard started == generation else { return }
        if piece.isFinal {
            settled += piece.text
            pending = ""
        } else {
            pending = piece.text
        }
        onText?(current)
    }

    public func finish() async -> String {
        let pipeline = pipeline
        stopCapture()
        await pipeline?.finish()
        let said = current
        onText = nil
        generation += 1
        return said
    }

    public func cancel() async {
        let pipeline = pipeline
        stopCapture()
        onText = nil
        generation += 1
        settled = ""
        pending = ""
        await pipeline?.cancel()
    }

    private func stopCapture() {
        capture?.stop(deactivate: true)
        capture = nil
        feeding?.cancel()
        feeding = nil
        pipeline = nil
        recentLevels = []
        guard hasRoom else { return }
        hasRoom = false
        Task { await giveRoomBack() }
    }
}
#endif
