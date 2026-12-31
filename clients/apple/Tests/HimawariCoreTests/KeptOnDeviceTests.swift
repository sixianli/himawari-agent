import Foundation
import Testing
@testable import HimawariCore

@Suite("删账号后手机上留的东西")
struct KeptOnDeviceTests {
    private let base = FileManager.default.temporaryDirectory.appendingPathComponent("kept-\(UUID().uuidString)")

    private func put(_ path: String) throws -> URL {
        let file = base.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("内容".utf8).write(to: file)
        return file
    }

    @Test("声纹、聊天里的文件、以后新加的东西都清掉；旁边的文件夹不动，原来的位置还能再存")
    func everythingGoes() throws {
        defer { try? FileManager.default.removeItem(at: base) }
        let prints = FileVoiceprintStore(url: base.appendingPathComponent("support/listening/voiceprint.json"))
        let voice = try #require(Voiceprint(model: "m", samples: [[1, 0]], enrolledAt: Date()))
        try prints.save(voice)
        let kept = try ["support/chat-files/msg/照片.jpg", "support/没见过的.db", "support/没见过的.db-wal"].map(put)
        let beside = try put("别人的/文件.txt")
        #expect(KeptOnDevice.empty([base.appendingPathComponent("support"), base.appendingPathComponent("没有这个文件夹")]))
        #expect(try prints.load() == nil)
        #expect(kept.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) })
        #expect(!FileManager.default.fileExists(atPath: base.appendingPathComponent("support/chat-files/msg").path))
        #expect(FileManager.default.fileExists(atPath: beside.path))
        try Data("新".utf8).write(to: base.appendingPathComponent("support/listening/voiceprint.json"))
    }

    @Test("指到外面的链接只删链接，不动外面的文件")
    func linksOutside() throws {
        defer { try? FileManager.default.removeItem(at: base) }
        let outside = try put("外面/文件.txt")
        _ = try put("support/a.txt")
        try FileManager.default.createSymbolicLink(at: base.appendingPathComponent("support/链接"), withDestinationURL: base.appendingPathComponent("外面"))
        #expect(KeptOnDevice.empty([base.appendingPathComponent("support")]))
        #expect(FileManager.default.fileExists(atPath: outside.path))
        #expect(try FileManager.default.contentsOfDirectory(atPath: base.appendingPathComponent("support").path).isEmpty)
    }
}
