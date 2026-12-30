#if os(macOS)
import Foundation
import HimawariCore
import HimawariListenEngine

struct OwnerGateRun {
    private struct Case {
        enum Kind: String { case owner, other, ownerAfterOther }
        let kind: Kind
        let sound: [Float]
        let from: Int
        let to: Int
    }

    private struct Score {
        var shares: [Double] = []
        var likeness: [Float] = []
        var mean: Double { shares.isEmpty ? 1 : shares.reduce(0, +) / Double(shares.count) }
        var mostlyWrong: Double { shares.isEmpty ? 1 : Double(shares.count { $0 > 0.5 }) / Double(shares.count) }
    }

    private static let speakersNeedFiles = 300
    private static let enrollmentSeconds = 3.2
    private static let longSeconds = 2.0
    private static let level: Float = 0.05
    private static let mostOwnerLost = 0.02
    private static let mostOthersIn = 0.05

    let options: Options

    func run() async throws {
        let speakers = try Self.speakers(in: options.path("speakers")).prefix(Int(options.number("count", default: 20)))
        let noise = try options.optionalPath("noise").map { try Self.wavs(in: $0).flatMap { try Audio.monoSamples($0) } } ?? []
        let snr = options.number("snr", default: 10)
        let perSpeaker = Int(options.number("sentences", default: 80))
        let embedder = CamPlusSpeakerEmbedder()
        try await embedder.prepare()
        var random = SeededGenerator(seed: UInt64(options.number("seed", default: 7)))
        var scores: [Case.Kind: Score] = [:]
        var judged = 0
        var long: [Case.Kind: Score] = [:]
        var spent = 0.0
        for (index, speaker) in speakers.enumerated() {
            let files = speaker.files.shuffled(using: &random)
            var enrolled: [[Float]] = []
            var own: [[Float]] = []
            for file in files where enrolled.count < 3 || own.count < perSpeaker {
                let sound = try Audio.monoSamples(file)
                let said = Self.spoken(sound)
                let enrolls = Double(sound.count) > Self.enrollmentSeconds * Audio.rate && Double(said.count) >= CamPlusSpeakerEmbedder.minimumSeconds * Audio.rate
                if enrolled.count < 3, enrolls {
                    enrolled.append(try await embedder.embedding(samples: said, sampleRate: Audio.rate))
                } else if own.count < perSpeaker {
                    own.append(said)
                }
            }
            guard let voiceprint = Voiceprint(model: embedder.model, samples: enrolled, enrolledAt: Date()) else { throw EvalFailure.noEnrollment }
            let strangers = speakers.indices.filter { $0 != index }
            let others = try (0 ..< perSpeaker).map { _ in
                let stranger = speakers[strangers.randomElement(using: &random) ?? index]
                return try Self.spoken(Audio.monoSamples(stranger.files.randomElement(using: &random) ?? stranger.files[0]))
            }
            let edge = [Float](repeating: 0, count: Int(Audio.rate))
            var pending: [Case] = []
            func add(_ sound: [Float], _ kind: Case.Kind, before: [Float]) {
                let clean = edge + before + sound + edge
                let offset = noise.count > clean.count ? Int.random(in: 0 ..< noise.count - clean.count, using: &random) : 0
                pending.append(Case(kind: kind, sound: Self.noisy(clean, noise: noise, from: offset, snr: snr), from: edge.count + before.count, to: edge.count + before.count + sound.count))
            }
            for mine in own { add(mine, .owner, before: []) }
            for theirs in others { add(theirs, .other, before: []) }
            for (mine, theirs) in zip(own, others) { add(mine, .ownerAfterOther, before: theirs + [Float](repeating: 0, count: 3_200)) }
            for item in pending {
                var gate = VoiceOwnerGate()
                var heard: [Float] = []
                for start in stride(from: 0, to: item.sound.count, by: 320) {
                    var steps = gate.take(Array(item.sound[start ..< min(start + 320, item.sound.count)]))
                    while !steps.isEmpty {
                        switch steps.removeFirst() {
                        case let .sound(more): heard += more
                        case let .ask(question):
                            let began = Date()
                            let vector = try await embedder.embedding(samples: question.samples, sampleRate: Audio.rate)
                            spent += Date().timeIntervalSince(began)
                            judged += 1
                            let likeness = voiceprint.likeness(vector, model: embedder.model)
                            scores[item.kind, default: Score()].likeness.append(likeness ?? -.infinity)
                            steps += gate.judged(question.id, likeness: likeness)
                        case .someoneSpeaks, .decided, .ended: break
                        }
                    }
                }
                for case let .sound(more) in gate.finish() { heard += more }
                guard heard.count == item.sound.count else { throw EvalFailure.synthesisFailed("the gate changed the length of the sound") }
                let silenced = Double((item.from ..< item.to).count { heard[$0] == 0 && item.sound[$0] != 0 }) / Double(item.to - item.from)
                let wrong = item.kind == .other ? 1 - silenced : silenced
                scores[item.kind, default: Score()].shares.append(wrong)
                if Double(item.to - item.from) >= Self.longSeconds * Audio.rate { long[item.kind, default: Score()].shares.append(wrong) }
            }
        }
        for kind in [Case.Kind.owner, .other, .ownerAfterOther] {
            let score = scores[kind] ?? Score()
            print("OWNER_GATE \(kind.rawValue) n=\(score.shares.count) wrong=\(Self.percent(score.mean)) mostlyWrong=\(Self.percent(score.mostlyWrong)) atLeastTwoSeconds=\(Self.percent((long[kind] ?? Score()).mean))/\((long[kind] ?? Score()).shares.count) likeness=\(Self.spread(score.likeness))")
        }
        print("OWNER_GATE judged=\(judged) milliseconds=\(judged == 0 ? 0 : Int(spent / Double(judged) * 1000))")
        let passes = [scores, long].allSatisfy { ($0[.owner]?.mean ?? 1) <= Self.mostOwnerLost && ($0[.other]?.mean ?? 1) <= Self.mostOthersIn }
        print("OWNER_GATE \(passes ? "PASSED" : "FAILED")")
        if !passes { throw EvalFailure.synthesisFailed("the owner gate is over its limits") }
    }

    private static func speakers(in folder: URL) throws -> [(name: String, files: [URL])] {
        try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .map { (name: $0.lastPathComponent, files: (try? wavs(in: $0)) ?? []) }
            .filter { $0.files.count > speakersNeedFiles }
            .sorted { $0.name < $1.name }
    }

    private static func wavs(in folder: URL) throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "wav" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private static func spoken(_ sound: [Float]) -> [Float] {
        let levels = stride(from: 0, to: sound.count - 319, by: 320).map { Audio.power(Array(sound[$0 ..< $0 + 320])).squareRoot() }
        let least = (levels.max() ?? 0) * 0.1
        guard let first = levels.firstIndex(where: { $0 > least }), let last = levels.lastIndex(where: { $0 > least }) else { return sound }
        let cut = Array(sound[first * 320 ..< (last + 1) * 320])
        let gain = level / Float(Audio.power(cut).squareRoot())
        return cut.map { $0 * gain }
    }

    private static func noisy(_ clean: [Float], noise: [Float], from offset: Int, snr: Double) -> [Float] {
        guard noise.count > clean.count else { return clean }
        let part = noise[offset ..< offset + clean.count]
        let loudness = Float(Audio.power(Array(part)).squareRoot())
        guard loudness > 0 else { return clean }
        let gain = level / loudness / Float(pow(10, snr / 20))
        return zip(clean, part).map { $0 + $1 * gain }
    }

    private static func spread(_ values: [Float]) -> String {
        let sorted = values.filter(\.isFinite).sorted()
        guard !sorted.isEmpty else { return "none" }
        let points = [0, 0.05, 0.5, 0.95, 1].map { String(format: "%.2f", sorted[Int($0 * Double(sorted.count - 1))]) }
        return points.joined(separator: "/") + " unreadable=\(values.count - sorted.count)"
    }

    private static func percent(_ share: Double) -> String { String(format: "%.1f%%", share * 100) }
}
#endif
