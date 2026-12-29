#if os(macOS)
import CoreML
import Foundation
import HimawariCore
import HimawariListenEngine

struct EmbedderCheck {
    struct Reference: Decodable {
        struct Sound: Decodable { let pitch, bright, seconds: Double; let frames: Int; let means, spreads, embedding: [Float] }
        struct Made: Decodable { let frames: Int; let embedding: [Float] }
        let sounds: [Sound]
        let made: [Made]
    }

    let options: Options

    func run() async throws {
        let reference = try JSONDecoder().decode(Reference.self, from: Data(contentsOf: options.path("reference")))
        print("CHECK macOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
        for (name, units) in [("cpuOnly", MLComputeUnits.cpuOnly), ("cpuAndGPU", .cpuAndGPU), ("all", .all), ("cpuAndNeuralEngine", .cpuAndNeuralEngine)] {
            do { try check(name, units, reference) } catch { print("CHECK \(name) threw \(error)") }
        }
        if let folder = options.optionalPath("speakers") { try await files(folder) }
    }

    private func check(_ name: String, _ units: MLComputeUnits, _ reference: Reference) throws {
        let settings = MLModelConfiguration()
        settings.computeUnits = units
        let filterbank = try MLModel(contentsOf: CamPlusSpeakerEmbedder.bundledModelURL(CamPlusSpeakerEmbedder.filterbankName), configuration: settings)
        let network = try MLModel(contentsOf: CamPlusSpeakerEmbedder.bundledModelURL(CamPlusSpeakerEmbedder.networkName), configuration: settings)
        for made in reference.made {
            var bands: [Float] = []
            for frame in 0 ..< made.frames {
                for band in 0 ..< 80 {
                    bands.append(Float(2 * sin(0.13 * Double(frame) + 0.37 * Double(band)) + cos(0.05 * Double(frame) * Double(band % 7))))
                }
            }
            let (embedding, layout) = try answer(network, bands, [1, made.frames, 80], "feats", "embedding")
            print("CHECK \(name) network frames=\(made.frames) cosine=\(cosine(embedding, made.embedding)) length=\(length(embedding)) expected=\(length(made.embedding)) \(layout)")
        }
        for sound in reference.sounds {
            let samples = Self.voice(sound)
            let (raw, layout) = try answer(filterbank, samples, [1, samples.count], "waveform", "features")
            let frames = raw.count / 80
            var centred = raw
            var worstMean: Float = 0
            var worstSpread: Float = 0
            for band in 0 ..< 80 {
                let column = (0 ..< frames).map { raw[$0 * 80 + band] }
                let mean = column.reduce(0, +) / Float(frames)
                let spread = (column.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Float(frames)).squareRoot()
                worstMean = max(worstMean, abs(mean - sound.means[band]))
                worstSpread = max(worstSpread, abs(spread - sound.spreads[band]))
                for frame in 0 ..< frames { centred[frame * 80 + band] -= mean }
            }
            let (embedding, _) = try answer(network, centred, [1, frames, 80], "feats", "embedding")
            print("CHECK \(name) sound pitch=\(sound.pitch) seconds=\(sound.seconds) frames=\(frames)/\(sound.frames) mean+-\(worstMean) spread+-\(worstSpread) cosine=\(cosine(embedding, sound.embedding)) \(layout)")
        }
    }

    private func files(_ folder: URL) async throws {
        let embedder = CamPlusSpeakerEmbedder()
        let reference = try JSONDecoder().decode(Reference.self, from: Data(contentsOf: options.path("reference")))
        for sound in reference.sounds {
            let embedding = try await embedder.embedding(samples: Self.voice(sound), sampleRate: Audio.rate)
            print("CHECK shipped sound pitch=\(sound.pitch) seconds=\(sound.seconds) cosine=\(cosine(embedding, sound.embedding))")
        }
        let speakers = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).sorted { $0.path < $1.path }.prefix(4)
        var first: [Float] = []
        for speaker in speakers {
            let file = try FileManager.default.contentsOfDirectory(at: speaker, includingPropertiesForKeys: nil).filter { $0.pathExtension == "wav" }.sorted { $0.path < $1.path }[0]
            let read = try Audio.monoSamples(file)
            let data = try Data(contentsOf: file).dropFirst(44)
            let raw = data.withUnsafeBytes { bytes in (0 ..< bytes.count / 2).map { Float(bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32768 } }
            let worst = zip(read, raw).map { abs($0 - $1) }.max() ?? -1
            let embedding = try await embedder.embedding(samples: read, sampleRate: Audio.rate)
            if first.isEmpty { first = embedding }
            print("CHECK file \(file.lastPathComponent) samples=\(read.count)/\(raw.count) worst=\(worst) toFirst=\(cosine(embedding, first)) length=\(length(embedding)) head=\(embedding.prefix(4))")
        }
    }

    private func answer(_ model: MLModel, _ values: [Float], _ shape: [Int], _ name: String, _ result: String) throws -> ([Float], String) {
        let input = try MLMultiArray(shape: shape.map { NSNumber(value: $0) }, dataType: .float32)
        for index in values.indices { input[index] = NSNumber(value: values[index]) }
        let output = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: [name: MLFeatureValue(multiArray: input)]))
        guard let array = output.featureValue(for: result)?.multiArrayValue else { throw EvalFailure.missingFile(result) }
        return ((0 ..< array.count).map { array[$0].floatValue }, "shape=\(array.shape) strides=\(array.strides) type=\(array.dataType.rawValue)")
    }

    private func length(_ values: [Float]) -> Float { values.reduce(0) { $0 + $1 * $1 }.squareRoot() }

    private func cosine(_ one: [Float], _ other: [Float]) -> Float {
        zip(one, other).reduce(0) { $0 + $1.0 * $1.1 } / (length(one) * length(other))
    }

    private static func voice(_ sound: Reference.Sound) -> [Float] {
        var state = 1
        return (0 ..< Int(sound.seconds * 16_000)).map { index in
            let time = Double(index) / 16_000
            var value = 0.0
            for harmonic in 1 ... 24 {
                let pitch = Double(harmonic) * sound.pitch
                let away = (pitch - sound.bright) / 600
                value += sin(2 * .pi * pitch * time + Double(harmonic * harmonic)) * exp(-away * away)
            }
            value *= 0.05 * (1 + 0.5 * sin(2 * .pi * 4 * time))
            state = (state * 1_103_515_245 + 12_345) & 0x7FFF_FFFF
            return Float(value + (Double(state) / 2_147_483_648 - 0.5) * 0.01)
        }
    }
}
#endif
