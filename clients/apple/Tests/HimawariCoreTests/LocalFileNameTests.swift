import Foundation
import Testing
@testable import HimawariCore

@Suite("本地文件名")
struct LocalFileNameTests {
    @Test("有扩展名的名字原样保留")
    func keepsExtension() {
        #expect(LocalFileName.make("poem.html", mediaType: "text/html") == "poem.html")
        #expect(LocalFileName.make("a/b.png", mediaType: "image/png") == "a_b.png")
    }

    #if canImport(UniformTypeIdentifiers)
    @Test("没有扩展名的照片按类型补上扩展名")
    func addsExtensionFromMediaType() {
        #expect(LocalFileName.make("照片", mediaType: "image/jpeg") == "照片.jpeg")
        #expect(LocalFileName.make("拍的照片", mediaType: "image/png") == "拍的照片.png")
        #expect(LocalFileName.make("我现在的位置", mediaType: "text/plain; charset=utf-8") == "我现在的位置.txt")
    }

    @Test("认不出的类型不乱补")
    func unknownTypeStaysPlain() {
        #expect(LocalFileName.make("笔记", mediaType: "application/x-nothing-known") == "笔记")
    }
    #endif

    @Test("落盘后的文件名带扩展名，内容不变")
    func writesWithExtension() throws {
        let url = try LocalFileName.write(Data([1, 2, 3]), fileId: "thread-artifact:\(UUID().uuidString)", name: "照片", mediaType: "image/png")
        #if canImport(UniformTypeIdentifiers)
        #expect(url.pathExtension == "png")
        #endif
        #expect(try Data(contentsOf: url) == Data([1, 2, 3]))
    }

    @Test("同一个文件每次得到同一个位置")
    func locationIsStable() {
        let first = LocalFileName.location(fileId: "thread-artifact:1", name: "a.html", mediaType: "text/html")
        let second = LocalFileName.location(fileId: "thread-artifact:1", name: "a.html", mediaType: "text/html")
        #expect(first == second)
        #expect(first.lastPathComponent == "a.html")
        #expect(first.deletingLastPathComponent().lastPathComponent == "thread-artifact:1")
    }

    @Test("删掉一个文件的本机副本，别的文件不动")
    func removesOnlyThatFile() throws {
        let gone = "thread-artifact:\(UUID().uuidString)"
        let kept = "thread-artifact:\(UUID().uuidString)"
        let goneAt = try LocalFileName.write(Data([1]), fileId: gone, name: "a.html", mediaType: "text/html")
        let keptAt = try LocalFileName.write(Data([2]), fileId: kept, name: "a.html", mediaType: "text/html")
        LocalFileName.remove(fileId: gone)
        #expect(!FileManager.default.fileExists(atPath: goneAt.path))
        #expect(try Data(contentsOf: keptAt) == Data([2]))
        LocalFileName.remove(fileId: gone)
        LocalFileName.remove(fileId: kept)
    }
}
