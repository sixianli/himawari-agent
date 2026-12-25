import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct AttachmentSendTests {
    final class HeldUploads: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var held: [CheckedContinuation<HTTPExchangeResponse, Never>] = []
        private var answers: [HTTPExchangeResponse]
        private(set) var uploads = 0

        init(answers: [HTTPExchangeResponse]) {
            self.answers = answers
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if path.hasSuffix("/config") {
                let limits = #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,"attachments":{"imageCharacters":100000,"perMessage":3,"messageCharacters":65536,"fileBytes":1000,"chunkBytes":4}}"#
                return HTTPExchangeResponse(status: 200, body: Data(limits.utf8))
            }
            if path.hasSuffix("/files/begin") {
                return HTTPExchangeResponse(status: 201, body: Data(#"{"uploadId":"\#(String(repeating: "d", count: 40))","received":3,"chunkBytes":4}"#.utf8))
            }
            if path.hasSuffix("/files/complete") {
                return await withCheckedContinuation { continuation in
                    lock.withLock {
                        uploads += 1
                        held.append(continuation)
                    }
                }
            }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }

        func waiting() -> Int {
            lock.withLock { held.count }
        }

        func release() {
            let next = lock.withLock { () -> (CheckedContinuation<HTTPExchangeResponse, Never>, HTTPExchangeResponse)? in
                guard !held.isEmpty, !answers.isEmpty else { return nil }
                return (held.removeFirst(), answers.removeFirst())
            }
            if let (continuation, answer) = next { continuation.resume(returning: answer) }
        }
    }

    private func store(_ exchange: HeldUploads) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private let photo = ChatAttachment(id: "P1", name: "收据", content: .image(data: Data([9, 8, 7]), mimeType: "image/png"))

    @Test func aMessageWithAPhotoShowsInTheChatBeforeThePhotoHasUploaded() async throws {
        let exchange = HeldUploads(answers: [HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt","original":null,"name":"收据","bytes":3,"kind":"image","placed":false}"#.utf8))])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        let shown = chat.queuedMessages(in: "t")
        #expect(shown.map(\.id) == ["m-1"])
        #expect(shown.first?.state == .sending)
        #expect(MessageAttachments.shown(shown.first?.message.text ?? "").text == "报销这张")
        #expect(MessageAttachments.shown(shown.first?.message.text ?? "").attachments.map(\.ref) == ["local:P1"])
        #expect(await chat.attachmentImage("local:P1") == Data([9, 8, 7]))
        chat.attachmentImages = ImageMemory()
        #expect(await chat.attachmentImage("local:P1") == Data([9, 8, 7]))
        #expect(await chat.attachmentImage("local:unknown") == nil)
        #expect(chat.isPreparing(in: "t"))
        exchange.release()
        try await sending.value
        #expect(!chat.isPreparing(in: "t"))
        #expect(chat.queuedMessages(in: "t").map(\.id) == ["m-1"])
        #expect(MessageAttachments.shown(chat.queuedMessages(in: "t").first?.message.text ?? "").attachments.map(\.ref) == ["payload:receipt"])
        #expect(await chat.attachmentImage("payload:receipt") == Data([9, 8, 7]))
    }

    @Test func aPhotoThatFailsToUploadStaysInTheChatWithRetryInsteadOfVanishing() async throws {
        let exchange = HeldUploads(answers: [
            HTTPExchangeResponse(status: 500, body: Data()),
            HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt","original":null,"name":"收据","bytes":3,"kind":"image","placed":false}"#.utf8)),
        ])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        exchange.release()
        try await sending.value
        #expect(chat.queuedMessages(in: "t").map(\.id) == ["m-1"])
        #expect(chat.queuedMessages(in: "t").first?.state == .failed)
        let retried = Task { await chat.retry("m-1") }
        await until { exchange.waiting() == 1 }
        #expect(chat.queuedMessages(in: "t").first?.state == .sending)
        exchange.release()
        await retried.value
        #expect(exchange.uploads == 2)
        #expect(MessageAttachments.shown(chat.queuedMessages(in: "t").first?.message.text ?? "").attachments.map(\.ref) == ["payload:receipt"])
    }

    @Test func stoppingAnUploadTakesTheMessageBackOutOfTheChat() async throws {
        let exchange = HeldUploads(answers: [HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt","original":null,"name":"收据","bytes":3,"kind":"image","placed":false}"#.utf8))])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        chat.withdrawPreparing(in: "t")
        exchange.release()
        await #expect(throws: CancellationError.self) { try await sending.value }
        #expect(chat.queuedMessages(in: "t").isEmpty)
    }

    final class FileServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var received = 0
        private var failNextChunk: Bool
        private(set) var offsets: [Int] = []
        private(set) var stored = Data()

        init(failFirstChunk: Bool) {
            failNextChunk = failFirstChunk
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            return lock.withLock {
                if path.hasSuffix("/config") {
                    return HTTPExchangeResponse(status: 200, body: Data(#"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,"attachments":{"imageCharacters":100000,"perMessage":3,"messageCharacters":65536,"fileBytes":1000,"chunkBytes":4}}"#.utf8))
                }
                if path.hasSuffix("/files/begin") {
                    return HTTPExchangeResponse(status: 201, body: Data(#"{"uploadId":"\#(String(repeating: "d", count: 40))","received":\#(received),"chunkBytes":4}"#.utf8))
                }
                if path.hasSuffix("/files/chunk") {
                    if failNextChunk {
                        failNextChunk = false
                        return HTTPExchangeResponse(status: 503, body: Data())
                    }
                    let piece = Data(base64Encoded: body["data"] as? String ?? "") ?? Data()
                    offsets.append(body["offset"] as? Int ?? -1)
                    stored += piece
                    received += piece.count
                    return HTTPExchangeResponse(status: 200, body: Data(#"{"received":\#(received)}"#.utf8))
                }
                if path.hasSuffix("/files/complete") {
                    return HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:card","original":"payload:orig","name":"导出.md","bytes":\#(received),"kind":"text","placed":true}"#.utf8))
                }
                return HTTPExchangeResponse(status: 503, body: Data())
            }
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    private func store(_ exchange: HTTPExchange, local: LocalStore, shelf: ChatFileShelf) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: local, heartbeatSeconds: { .infinity }, onSessionInvalid: {}, files: shelf)
    }

    @Test func aFileCutOffByTheNetworkWaitsAndAfterTheAppReopensPicksUpWhereItStopped() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-\(UUID().uuidString)")
        let shelf = ChatFileShelf(directory: folder)
        let body = Data("第一行\n第二行\n最后一行\n".utf8)
        let kept = try shelf.keep(body, named: "导出.md", id: "F1")
        let file = ChatAttachment(id: "F1", name: "导出.md", content: .file(kept))
        let local = MemoryLocalStore()
        let server = FileServer(failFirstChunk: true)

        let before = try store(server, local: local, shelf: shelf)
        try await before.send("从头到尾过一遍", attachments: [file], requestId: "REQ", in: "t", messageId: "m-1")
        #expect(before.queuedMessages(in: "t").first?.state == .failed)
        await until { before.fileStatus("local:F1")?.stage != nil }
        #expect(before.fileStatus("local:F1") == ChatFileStatus(stage: .uploading(received: 0, total: body.count), paused: true))
        #expect(before.preparingProblems["m-1"] == nil)
        before.stop()

        let after = try store(server, local: local, shelf: shelf)
        #expect(after.queuedMessages(in: "t").map(\.id) == ["m-1"])
        #expect(MessageAttachments.shown(after.queuedMessages(in: "t").first?.message.text ?? "").attachments.map(\.ref) == ["local:F1"])
        await after.retry("m-1")
        #expect(server.stored == body)
        #expect(server.offsets == Array(stride(from: 0, to: body.count, by: 4)))
        let sent = MessageAttachments.shown(after.queuedMessages(in: "t").first?.message.text ?? "")
        #expect(sent.text == "从头到尾过一遍")
        #expect(sent.attachments.map(\.ref) == ["payload:card"])
        await until { after.fileStatus("payload:card")?.stage == .done(total: body.count, placed: true) }
        #expect(after.fileStatus("payload:card") == ChatFileStatus(stage: .done(total: body.count, placed: true), paused: false))
        #expect(!FileManager.default.fileExists(atPath: kept.path))
    }

    @Test func anUploadThatWaitedContinuesAfterAnUpdateMovedTheAppFolder() async throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: base) }
        let old = ChatFileShelf(directory: base.appendingPathComponent("old", isDirectory: true))
        let body = Data("第一行\n最后一行\n".utf8)
        let file = ChatAttachment(id: "F3", name: "导出.md", content: .file(try old.keep(body, named: "导出.md", id: "F3")))
        let local = MemoryLocalStore()
        let server = FileServer(failFirstChunk: true)
        let before = try store(server, local: local, shelf: old)
        try await before.send("看一下", attachments: [file], requestId: "REQ", in: "t", messageId: "m-3")
        before.stop()

        let new = ChatFileShelf(directory: base.appendingPathComponent("new", isDirectory: true))
        try FileManager.default.moveItem(at: old.directory, to: new.directory)
        let after = try store(server, local: local, shelf: new)
        await after.retry("m-3")
        #expect(after.preparingProblems["m-3"] == nil)
        #expect(server.stored == body)
    }

    @Test func aFileWaitingInTheInputSurvivesTheCleanupAtLaunchAndGoesOutAfterwards() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let id = UUID().uuidString
        let left = folder.appendingPathComponent(id, isDirectory: true)
        try FileManager.default.createDirectory(at: left, withIntermediateDirectories: true)
        let body = Data("行程\n".utf8)
        let path = left.appendingPathComponent("行程.txt")
        try body.write(to: path)
        let local = MemoryLocalStore()
        let kept = try JSONEncoder().encode(ChatAttachment(id: id, name: "行程.txt", content: .file(ChatFileOnDisk(path: path.path, count: body.count))))
        try local.write("draft-attachment-\(id).json", kept)
        try local.write("drafts.json", Data(#"{"t":{"text":"照这个订","attachments":["\#(id)"]}}"#.utf8))

        let server = FileServer(failFirstChunk: false)
        let chat = try store(server, local: local, shelf: ChatFileShelf(directory: folder))
        let draft = chat.drafts.draft(in: "t")
        #expect(draft.text == "照这个订")
        await until { !draft.attachments.isEmpty }
        try await chat.send(draft.text, attachments: draft.attachments, requestId: draft.requestId, in: "t", messageId: "m-4")
        #expect(server.stored == body)
    }

    @Test func theLineUnderAPhotoAddsUpEveryPhotoAndSaysWhyItStopped() {
        let text = "看看\n\n<file name=\"一\" ref=\"local:A\" bytes=\"9\" kind=\"image\"/>\n\n<file name=\"二\" ref=\"local:B\" bytes=\"9\" kind=\"image\"/>"
        let megabyte = 1024 * 1024
        func upload(_ stages: [String: ChatFileStage], paused: Bool = false) -> PhotoUpload? {
            PhotoUpload.all(in: text) { ref in ChatFileStatus(stage: stages[ref], paused: paused) }
        }
        let half = upload(["local:A": .done(total: megabyte, placed: true), "local:B": .uploading(received: megabyte, total: 3 * megabyte)])
        #expect(half?.fraction == 0.5)
        #expect(half?.line(online: true) == L.format("chat.photo.sent", "2 / 4 MB"))
        let stopped = upload(["local:A": .uploading(received: megabyte, total: 2 * megabyte)], paused: true)
        #expect(stopped?.line(online: false) == L.format("chat.photo.offline", "1 MB"))
        #expect(stopped?.line(online: true) == L.format("chat.photo.paused", "1 MB"))
        #expect(upload([:]) == nil)
        #expect(upload(["local:A": .done(total: megabyte, placed: true), "local:B": .uploading(received: megabyte, total: megabyte)]) == nil)
        #expect(PhotoUpload.all(in: "<file name=\"a.pdf\" ref=\"local:C\" bytes=\"9\" kind=\"pdf\"/>") { _ in ChatFileStatus(stage: .uploading(received: 1, total: 9), paused: false) } == nil)
    }

    @Test func aFileOverTheServerLimitIsTakenBackOutWithBothSizes() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-\(UUID().uuidString)")
        let shelf = ChatFileShelf(directory: folder)
        let kept = try shelf.keep(Data(repeating: 1, count: 1001), named: "录像.mov", id: "F2")
        let chat = try store(FileServer(failFirstChunk: false), local: MemoryLocalStore(), shelf: shelf)
        await #expect(throws: ChatAttachmentProblem.fileTooLarge(bytes: 1001, limit: 1000)) {
            try await chat.send("", attachments: [ChatAttachment(id: "F2", name: "录像.mov", content: .file(kept))], requestId: "R", in: "t", messageId: "m-2")
        }
        #expect(ChatView.describe(ChatAttachmentProblem.fileTooLarge(bytes: 1001, limit: 1000)).contains(ChatFileSize.text(1000)))
    }
}
