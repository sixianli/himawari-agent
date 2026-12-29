import Foundation
import Testing
@testable import HimawariListenEngine

@Suite struct BundledSpeakerModelTests {
    private struct Reference: Decodable {
        struct Sound: Decodable {
            let pitch, bright, seconds: Double
            let embedding: [Float]
        }

        let sounds: [Sound]
    }

    private func voice(pitch: Double = 110, bright: Double = 500, seconds: Double) -> [Float] {
        var state = 1
        return (0 ..< Int(seconds * CamPlusSpeakerEmbedder.sampleRate)).map { index in
            let time = Double(index) / CamPlusSpeakerEmbedder.sampleRate
            var value = 0.0
            for harmonic in 1 ... 24 {
                let frequency = Double(harmonic) * pitch
                let away = (frequency - bright) / 600
                value += sin(2 * .pi * frequency * time + Double(harmonic * harmonic)) * exp(-away * away)
            }
            value *= 0.05 * (1 + 0.5 * sin(2 * .pi * 4 * time))
            state = (state * 1_103_515_245 + 12_345) & 0x7FFF_FFFF
            return Float(value + (Double(state) / 2_147_483_648 - 0.5) * 0.01)
        }
    }

    private func cosine(_ one: [Float], _ other: [Float]) -> Float {
        func product(_ first: [Float], _ second: [Float]) -> Float { zip(first, second).reduce(0) { $0 + $1.0 * $1.1 } }
        return product(one, other) / (product(one, one) * product(other, other)).squareRoot()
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

    @Test(.timeLimit(.minutes(5))) func theVoiceprintIsTheOneTheOriginalModelGives() async throws {
        let file = try #require(Bundle.module.url(forResource: "campplus", withExtension: "json", subdirectory: "Reference"))
        let reference = try JSONDecoder().decode(Reference.self, from: Data(contentsOf: file))
        #expect(reference.sounds.count == 4)
        let embedder = CamPlusSpeakerEmbedder()
        for sound in reference.sounds {
            let samples = voice(pitch: sound.pitch, bright: sound.bright, seconds: sound.seconds)
            let vector = try await embedder.embedding(samples: samples, sampleRate: CamPlusSpeakerEmbedder.sampleRate)
            #expect(cosine(vector, sound.embedding) > 0.999, "pitch \(sound.pitch) seconds \(sound.seconds)")
        }
    }

    @Test func audioShorterThanASecondIsRefusedInsteadOfWaiting() async {
        let embedder = CamPlusSpeakerEmbedder()
        await #expect(throws: CamPlusSpeakerEmbedder.Failure.self) {
            try await embedder.embedding(samples: voice(seconds: 0.5), sampleRate: CamPlusSpeakerEmbedder.sampleRate)
        }
    }
}
