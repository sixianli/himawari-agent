#if os(macOS)
import Foundation
import Testing
@testable import HimawariListenEngine

@Suite struct BundledSpeakerModelTests {
    private func voice(seconds: Double) -> [Float] {
        let count = Int(seconds * CamPlusSpeakerEmbedder.sampleRate)
        return (0..<count).map { index in
            let time = Double(index) / CamPlusSpeakerEmbedder.sampleRate
            return Float(0.3 * sin(2 * .pi * 180 * time) + 0.1 * sin(2 * .pi * 540 * time))
        }
    }

    @Test func bothSpeakerModelsShipInsideTheApp() throws {
        for name in CamPlusSpeakerEmbedder.bundledModelNames {
            let url = try CamPlusSpeakerEmbedder.bundledModelURL(name)
            #expect(FileManager.default.fileExists(atPath: url.appendingPathComponent("weights/weight.bin").path))
        }
    }

    @Test(.timeLimit(.minutes(5))) func theBundledModelsLoadAndTurnTwoSecondsOfVoiceIntoAVoiceprint() async throws {
        let embedder = CamPlusSpeakerEmbedder()
        try await embedder.prepare()
        let started = Date()
        let vector = try await embedder.embedding(samples: voice(seconds: 2), sampleRate: CamPlusSpeakerEmbedder.sampleRate)
        #expect(vector.count == 192)
        #expect(vector.contains { $0 != 0 && $0.isFinite })
        #expect(Date().timeIntervalSince(started) < 20)
    }

    @Test func audioShorterThanASecondIsRefusedInsteadOfWaiting() async {
        let embedder = CamPlusSpeakerEmbedder()
        await #expect(throws: CamPlusSpeakerEmbedder.Failure.self) {
            try await embedder.embedding(samples: voice(seconds: 0.5), sampleRate: CamPlusSpeakerEmbedder.sampleRate)
        }
    }
}
#endif
