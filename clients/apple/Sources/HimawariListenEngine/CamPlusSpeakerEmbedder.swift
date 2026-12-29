#if os(iOS) || os(macOS)
@preconcurrency import CoreML
import Foundation
import HimawariCore

package actor CamPlusSpeakerEmbedder: SpeakerEmbedder {
    package static let modelName = "campplus-zh-cn-common-v2-f316edb"
    package nonisolated let model = CamPlusSpeakerEmbedder.modelName
    package static let sampleRate: Double = 16_000
    package static let minimumSeconds: Double = 1
    package static let longestSeconds: Double = 60
    package static let filterbankName = "CamPlusPreprocessor_v2.mlmodelc"
    package static let networkName = "CamPlusPlus_v2.mlmodelc"
    package static let bundledModelNames = [filterbankName, networkName]

    private struct Models: @unchecked Sendable {
        let filterbank: MLModel
        let network: MLModel
    }

    private var models: Models?
    private var loading: Task<Models, Error>?

    private let units: MLComputeUnits

    package init(units: MLComputeUnits = .cpuOnly) {
        self.units = units
    }

    package enum Failure: Error {
        case tooShort
        case wrongSampleRate
        case modelMissing(String)
        case unreadable
    }

    package static func bundledModelURL(_ name: String) throws -> URL {
        guard let url = Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "SpeakerModels") else {
            throw Failure.modelMissing(name)
        }
        return url
    }

    package func prepare() async throws { _ = try await loaded() }

    private func loaded() async throws -> Models {
        if let models { return models }
        let task = loading ?? Task.detached(priority: .userInitiated) { [units] in
            let settings = MLModelConfiguration()
            settings.computeUnits = units
            return Models(
                filterbank: try MLModel(contentsOf: Self.bundledModelURL(Self.filterbankName), configuration: settings),
                network: try MLModel(contentsOf: Self.bundledModelURL(Self.networkName), configuration: settings)
            )
        }
        loading = task
        do {
            let made = try await task.value
            models = made
            return made
        } catch {
            loading = nil
            throw error
        }
    }

    package func embedding(samples: [Float], sampleRate: Double) async throws -> [Float] {
        guard sampleRate == Self.sampleRate else { throw Failure.wrongSampleRate }
        guard Double(samples.count) >= Self.minimumSeconds * sampleRate else { throw Failure.tooShort }
        let models = try await loaded()
        let heard = samples.prefix(Int(Self.longestSeconds * sampleRate))
        let sound = try MLMultiArray(shape: [1, NSNumber(value: heard.count)], dataType: .float32)
        sound.withUnsafeMutableBufferPointer(ofType: Float.self) { place, _ in
            for (index, sample) in heard.enumerated() { place[index] = sample }
        }
        let bands = try Self.answer(of: models.filterbank, to: sound, named: "waveform", giving: "features")
        try Self.centre(bands)
        return try Self.numbers(Self.answer(of: models.network, to: bands, named: "feats", giving: "embedding"))
    }

    private static func answer(of model: MLModel, to input: MLMultiArray, named name: String, giving result: String) throws -> MLMultiArray {
        let output = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: [name: MLFeatureValue(multiArray: input)]))
        guard let answer = output.featureValue(for: result)?.multiArrayValue, answer.dataType == .float32 else { throw Failure.unreadable }
        return answer
    }

    private static func centre(_ bands: MLMultiArray) throws {
        guard bands.shape.count == 3, bands.shape[1].intValue > 0 else { throw Failure.unreadable }
        let frames = bands.shape[1].intValue
        bands.withUnsafeMutableBufferPointer(ofType: Float.self) { values, strides in
            for band in 0 ..< bands.shape[2].intValue {
                var sum: Float = 0
                for frame in 0 ..< frames { sum += values[frame * strides[1] + band * strides[2]] }
                let mean = sum / Float(frames)
                for frame in 0 ..< frames { values[frame * strides[1] + band * strides[2]] -= mean }
            }
        }
    }

    private static func numbers(_ embedding: MLMultiArray) throws -> [Float] {
        guard let width = embedding.shape.last?.intValue, embedding.count == width, let step = embedding.strides.last?.intValue else { throw Failure.unreadable }
        return embedding.withUnsafeBufferPointer(ofType: Float.self) { values in (0 ..< width).map { values[$0 * step] } }
    }
}
#endif
