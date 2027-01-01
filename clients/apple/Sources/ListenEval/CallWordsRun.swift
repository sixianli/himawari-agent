#if os(macOS)
@preconcurrency import AVFoundation
import Foundation
import HimawariCore
import HimawariListenEngine
import Synchronization

struct CallWordsRun {
    private enum Kind: String, CaseIterable { case speech, noisySpeech, shortWord, sound }

    private struct Clip {
        let kind: Kind
        let name: String
        let said: String
        let sound: [Float]
    }

    private struct Heard {
        let clip: Clip
        let last: TranscriptPiece?
        let finals: [TranscriptPiece]
        var text: String { finals.map(\.text).joined() }
        var sureness: Double { finals.isEmpty ? 0 : finals.map(\.confidence).reduce(0, +) / Double(finals.count) }
    }

    private static let shortWords = ["停", "好", "对", "嗯", "不用", "可以", "行", "是的", "闭嘴", "继续"]
    private static let edge = [Float](repeating: 0, count: Int(Audio.rate * 0.9))
    private static let longestEnding = Duration.seconds(60)
    private static let mostSpeechLost = 0.01
    private static let leastSoundsStopped = 0.5

    let options: Options

    func run() async throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        var random = SeededGenerator(seed: UInt64(options.number("seed", default: 7)))
        let clips = try await clips(random: &random)
        print("CALL_WORDS_READY clips=\(clips.count) seconds=\(clips.map { $0.sound.count }.reduce(0, +) / Int(Audio.rate))")
        let transcripts = try await listen(clips.filter { $0.kind != .sound })
        let sounds = try await listen(clips.filter { $0.kind == .sound })
        let everything = transcripts + sounds
        if let folder = options.optionalPath("keep") { try Self.keep(everything, in: folder) }
        for kind in Kind.allCases {
            let of = everything.filter { $0.clip.kind == kind }
            let words = of.filter { !$0.text.isEmpty }
            let right = words.filter { Self.isRight($0) }
            print("CALL_WORDS_TOTAL \(kind.rawValue) clips=\(of.count) gaveWords=\(words.count) right=\(right.count) surenessOfWords=\(Self.spread(words.map(\.sureness))) surenessOfRight=\(Self.spread(right.map(\.sureness)))")
        }
        let kept = everything.filter { $0.clip.kind != .sound && !$0.text.isEmpty && Self.isRight($0) }.map(\.sureness)
        let stopped = sounds.filter { !$0.text.isEmpty }.map(\.sureness)
        for step in 1 ... 19 {
            let line = Double(step) / 20
            print("CALL_WORDS_LINE \(Self.two(line)) speechLost=\(Self.percent(Self.under(line, kept))) soundsStopped=\(Self.percent(Self.under(line, stopped)))")
        }
        let usable = (1 ... 19).map { Double($0) / 20 }.last { Self.under($0, kept) <= Self.mostSpeechLost }
        if let usable, Self.under(usable, stopped) >= Self.leastSoundsStopped {
            print("CALL_WORDS_CHOSEN \(Self.two(usable))")
        } else {
            print("CALL_WORDS_CHOSEN none")
        }
    }

    private func clips(random: inout SeededGenerator) async throws -> [Clip] {
        let speakers = try options.path("speakers")
        let said = try Self.transcripts(speakers.appendingPathComponent("TRANS.txt"))
        let count = Int(options.number("count", default: 60))
        let files = try FileManager.default.subpathsOfDirectory(atPath: speakers.path)
            .filter { $0.hasSuffix(".wav") && said[($0 as NSString).lastPathComponent] != nil }
            .sorted()
            .shuffled(using: &random)
            .prefix(count)
        let noises = try Self.wavs(in: options.path("noise"))
        let noise = try noises.flatMap { try Audio.monoSamples($0) }
        var clips: [Clip] = []
        for file in files {
            let name = (file as NSString).lastPathComponent
            let sound = try Audio.monoSamples(speakers.appendingPathComponent(file))
            clips.append(Clip(kind: .speech, name: name, said: said[name] ?? "", sound: sound))
            let from = noise.count > sound.count ? Int.random(in: 0 ..< noise.count - sound.count, using: &random) : 0
            clips.append(Clip(kind: .noisySpeech, name: name, said: said[name] ?? "", sound: Audio.mix(sound, noise: Array(noise[from ..< min(noise.count, from + sound.count)]), snr: 10)))
        }
        for voice in AVSpeechSynthesisVoice.speechVoices() where voice.language == "zh-CN" && !voice.voiceTraits.contains(.isNoveltyVoice) {
            for word in Self.shortWords {
                clips.append(Clip(kind: .shortWord, name: voice.identifier, said: word, sound: try await Self.said(word, by: voice.identifier)))
            }
        }
        let sounds = try Self.wavs(in: options.path("sounds")).shuffled(using: &random).prefix(Int(options.number("sounds-count", default: 120)))
        for file in sounds + noises {
            clips.append(Clip(kind: .sound, name: file.lastPathComponent, said: "", sound: try Audio.monoSamples(file)))
        }
        return clips
    }

    private func listen(_ clips: [Clip]) async throws -> [Heard] {
        let began = ContinuousClock.now
        var heard: [Heard] = []
        for clip in clips {
            let pipeline = try await SpeechPipeline.make(preferred: Locale(identifier: "zh-CN"), sensitivity: .medium, engine: .dictation, keepsEverySound: true)
            let pieces = Pieces()
            try await pipeline.start { pieces.add($0) }
            for piece in VoicePCM.pieces(Self.edge + clip.sound + Self.edge, rate: Audio.rate) {
                guard let buffer = Audio.buffer(piece) else { throw EvalFailure.synthesisFailed(clip.name) }
                pipeline.feed(buffer)
            }
            let ending = ContinuousClock.now
            await pipeline.finish(within: Self.longestEnding)
            let waited = ending.duration(to: .now)
            guard waited < Self.longestEnding else { throw EvalFailure.neverFinished(clip.name) }
            let mine = pieces.all.filter { !$0.text.isEmpty }
            let one = Heard(clip: clip, last: mine.last { !$0.isFinal }, finals: mine.filter(\.isFinal))
            heard.append(one)
            let written = one.text.isEmpty ? "nothing" : "final=\(Self.two(one.sureness)) early=\(one.last.map { Self.two($0.confidence) } ?? "none") said=\(clip.said) heard=\(one.text)"
            print("CALL_WORDS \(clip.kind.rawValue) \(clip.name) \(written) endedMs=\(Int(waited / .milliseconds(1))) \(heard.count)/\(clips.count) after=\(Int(began.duration(to: .now) / .seconds(1)))s")
        }
        return heard
    }

    private struct Kept: Encodable {
        let file: String
        let kind: String
        let said: String
        let heard: String
    }

    private static func keep(_ everything: [Heard], in folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var lines = Data()
        for (index, one) in everything.enumerated() {
            let name = "\(index + 1).pcm"
            try VoicePCM.data(one.clip.sound).write(to: folder.appendingPathComponent(name))
            lines += try JSONEncoder().encode(Kept(file: name, kind: one.clip.kind.rawValue, said: one.clip.said, heard: one.text)) + Data("\n".utf8)
        }
        try lines.write(to: folder.appendingPathComponent("heard.jsonl"))
    }

    private static func said(_ word: String, by voice: String) async throws -> [Float] {
        let window = SpeakerAudioWindow(seconds: 10)
        window.reset(at: 0)
        await SentenceSpeaker().read(word, voice: AVSpeechSynthesisVoice(identifier: voice)) { window.append($0) }
        let sound = window.slice(from: 0, to: 10)
        guard !sound.isEmpty else { throw EvalFailure.synthesisFailed(voice) }
        return sound
    }

    private static func transcripts(_ file: URL) throws -> [String: String] {
        let lines = try String(contentsOf: file, encoding: .utf8).split(whereSeparator: \.isNewline).dropFirst()
        return Dictionary(lines.compactMap { line in
            let columns = line.split(separator: "\t").map(String.init)
            return columns.count == 3 ? (columns[0], columns[2]) : nil
        }, uniquingKeysWith: { first, _ in first })
    }

    private static func wavs(in folder: URL) throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "wav" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private static func isRight(_ heard: Heard) -> Bool {
        let said = Array(heard.clip.said.filter(\.isLetter))
        let got = Array(heard.text.filter(\.isLetter))
        guard !said.isEmpty else { return false }
        var row = Array(0 ... got.count)
        for (index, letter) in said.enumerated() {
            var before = row[0]
            row[0] = index + 1
            for column in got.indices {
                let above = row[column + 1]
                row[column + 1] = min(above + 1, row[column] + 1, before + (letter == got[column] ? 0 : 1))
                before = above
            }
        }
        return Double(row[got.count]) <= 0.2 * Double(said.count)
    }

    private static func under(_ line: Double, _ values: [Double]) -> Double {
        values.isEmpty ? 0 : Double(values.count { $0 < line }) / Double(values.count)
    }

    private static func spread(_ values: [Double]) -> String {
        let sorted = values.sorted()
        guard !sorted.isEmpty else { return "none" }
        return [0, 0.01, 0.05, 0.5, 0.95, 1].map { two(sorted[Int($0 * Double(sorted.count - 1))]) }.joined(separator: "/")
    }

    private static func two(_ value: Double) -> String { String(format: "%.2f", value) }
    private static func percent(_ share: Double) -> String { String(format: "%.1f%%", share * 100) }
}

private final class Pieces: Sendable {
    private let kept = Mutex<[TranscriptPiece]>([])
    var all: [TranscriptPiece] { kept.withLock { $0 } }
    func add(_ piece: TranscriptPiece) { kept.withLock { $0.append(piece) } }
}
#endif
