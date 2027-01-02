import Foundation
import Testing
@testable import HimawariCore

@Suite("ADR 0444") struct NameEarTests {
    private static let apple = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    private static func ear() throws -> NameEar {
        let resources = apple.appending(path: "Sources/HimawariListenEngine/Resources")
        let exam = try StandbyExam.read(Data(contentsOf: resources.appending(path: "name-ear.json")))
        let nets = try FileManager.default.contentsOfDirectory(at: resources, includingPropertiesForKeys: nil)
            .filter { $0.lastPathComponent.hasPrefix("name-ear") && $0.pathExtension == "bin" }
            .map { try NameNet(Data(contentsOf: $0)) }
        try #require(nets.count > 1)
        return NameEar(nets: nets, bars: exam.bars)
    }

    private static func sound(_ name: String) throws -> [Float] {
        let wav = try Data(contentsOf: apple.deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/standby-call/\(name).wav"))
        let samples = wav.dropFirst(44).withUnsafeBytes { bytes in
            (0 ..< bytes.count / 2).map { Float(bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self)) / 32_768 }
        }
        let quiet = [Float](repeating: 0, count: NameFeatures.sampleRate)
        return quiet + samples + quiet
    }

    private static func calls(in name: String) throws -> [NameHeard] {
        var ear = try ear()
        let sound = try sound(name)
        return stride(from: 0, to: sound.count, by: 1_280)
            .flatMap { ear.hear(Array(sound[$0 ..< min($0 + 1_280, sound.count)])) }
            .filter(\.isCall)
    }

    @Test(arguments: ["himawari-meeting", "himawari-rain"])
    func hearsItsNameOnceWhileTheSentenceIsStillGoing(name: String) throws {
        let calls = try Self.calls(in: name)
        #expect(calls.count == 1)
        let end = try #require(calls.first?.endsAt)
        #expect((1.3 ... 2.3).contains(end))
    }

    @Test(arguments: ["snow-mountain", "others-chatting"])
    func doesNotWakeToOtherWords(name: String) throws {
        #expect(try Self.calls(in: name).isEmpty)
    }
}
