import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing

@Suite struct ChatAttachmentTests {
    private func config(image: Int = 1000, perMessage: Int = 3, message: Int = 65536, attachments: Bool = true, fileBytes: Int = 1_000_000, chunkBytes: Int = 8) -> String {
        let limits = attachments ? #","attachments":{"imageCharacters":\#(image),"perMessage":\#(perMessage),"messageCharacters":\#(message),"fileBytes":\#(fileBytes),"chunkBytes":\#(chunkBytes)}"# : ""
        return #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2\#(limits)}"#
    }

    private func ok(_ text: String, status: Int = 200) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: status, body: Data(text.utf8))
    }

    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
    }

    private func file(_ name: String, _ body: String) throws -> ChatFileOnDisk {
        try ChatFileShelf(directory: try TemporaryFolder().url).keep(Data(body.utf8), named: name, id: "F")
    }

    private func begun(received: Int = 0, chunk: Int = 8) -> HTTPExchangeResponse {
        ok(#"{"uploadId":"\#(String(repeating: "c", count: 40))","received":\#(received),"chunkBytes":\#(chunk)}"#, status: 201)
    }

    private func done(_ ref: String, name: String, bytes: Int, kind: String = "pdf", original: String = "payload:orig") -> HTTPExchangeResponse {
        ok(#"{"ref":"\#(ref)","original":"\#(original)","name":"\#(name)","bytes":\#(bytes),"kind":"\#(kind)","placed":true}"#, status: 201)
    }

    private func photo(_ ref: String = "payload:img", bytes: Int, sent: Int? = nil, chunk: Int = 1000) -> [HTTPExchangeResponse] {
        [
            begun(chunk: chunk),
            ok(#"{"received":\#(sent ?? bytes)}"#),
            ok(#"{"ref":"\#(ref)","original":null,"name":"照片","bytes":\#(bytes),"kind":"image","placed":false}"#, status: 201),
        ]
    }

    private func body(_ request: URLRequest) throws -> [String: Any] {
        let data = try #require(request.httpBody)
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    struct Shrinker: ImageFitting {
        func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)? {
            (Data(repeating: 7, count: min(3, maxBytes)), "image/jpeg")
        }
    }

    @Test func theBubbleShownBeforeUploadingLaysOutLikeTheSentMessageWithTheLocalPhoto() async throws {
        let place = SharedPlace(latitude: 34.70251, longitude: 135.49594, accuracy: 12.4, address: "大阪市北区梅田一丁目")
        let chosen = [
            ChatAttachment(id: "P1", name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/png")),
            ChatAttachment(id: "F1", name: "合同.pdf", content: .file(try file("合同.pdf", "正文"))),
            ChatAttachment(name: "我现在的位置", content: .place(place)),
        ]
        let early = MessageAttachments.provisional(text: "这是哪", attachments: chosen)
        #expect(early.images == ["local:P1": Data([1, 2, 3])])
        let exchange = RecordingExchange([
            ok(config()),
        ] + photo(bytes: 3) + [
            begun(),
            ok(#"{"received":6}"#),
            done("payload:pdf", name: "合同.pdf", bytes: 6),
        ])
        let sent = try await api(exchange).compose(text: "这是哪", attachments: chosen, requestId: "REQ", threadId: "T", images: nil)
        let before = MessageAttachments.shown(early.text)
        let after = MessageAttachments.shown(sent)
        #expect(before.text == after.text)
        #expect(before.attachments.map(\.name) == after.attachments.map(\.name))
        #expect(before.attachments.map(\.bytes) == after.attachments.map(\.bytes))
        #expect(before.attachments.map(\.ref) == ["local:P1", "local:F1"])
        #expect(MessageAttachments.places(early.text) == MessageAttachments.places(sent))
    }

    @Test func aPhotoIsUploadedButALocationGoesInTheMessageAsAPlaceNotAFile() async throws {
        let exchange = RecordingExchange([
            ok(config()),
        ] + photo(bytes: 3))
        let place = SharedPlace(latitude: 34.70251, longitude: 135.49594, accuracy: 12.4, address: "大阪市北区梅田一丁目")
        let composed = try await api(exchange).compose(
            text: "这是哪",
            attachments: [
                ChatAttachment(name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/png")),
                ChatAttachment(name: "我现在的位置", content: .place(place)),
            ],
            requestId: "REQ",
            threadId: "T",
            images: nil
        )
        #expect(composed == "这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>\n\n<place lat=\"34.70251\" lon=\"135.49594\" accuracy=\"12\" address=\"大阪市北区梅田一丁目\"/>")
        #expect(exchange.requests.map { $0.url?.lastPathComponent } == ["config", "begin", "chunk", "complete"])
        let first = try body(exchange.requests[1])
        #expect(first["as"] as? String == "image")
        #expect(first["threadId"] as? String == "T")
        #expect((first["requestId"] as? String)?.hasPrefix("REQ-0-image-") == true)
        #expect(Data(base64Encoded: try body(exchange.requests[2])["data"] as? String ?? "") == Data([1, 2, 3]))
        let shown = MessageAttachments.shown(composed)
        #expect(shown.text == "这是哪")
        #expect(shown.attachments.map(\.name) == ["照片"])
        #expect(MessageAttachments.places(composed) == [SharedPlace(latitude: 34.70251, longitude: 135.49594, accuracy: 12, address: "大阪市北区梅田一丁目")])
    }

    @Test func aLocationAloneNeedsNoServerCallAndReadsBackAsItsAddress() async throws {
        let exchange = RecordingExchange([])
        let place = SharedPlace(latitude: 35.75, longitude: 139.73, accuracy: -1, address: "北区\"豊島\"<8-4-1>\n東京都")
        let composed = try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "位置", content: .place(place))], requestId: "R", threadId: "T", images: nil)
        #expect(exchange.requests.isEmpty)
        #expect(composed == "<place lat=\"35.75000\" lon=\"139.73000\" address=\"北区豊島8-4-1 東京都\"/>")
        #expect(MessageAttachments.shown(composed).text.isEmpty)
        #expect(MessageAttachments.preview(composed) == "北区豊島8-4-1 東京都")
        #expect(MessageAttachments.places("<place lat=\"91\" lon=\"0\"/>").isEmpty)
        #expect(MessageAttachments.shown("看 <place lat=\"1\" lon=\"2\"/> 这里").text == "看 <place lat=\"1\" lon=\"2\"/> 这里")
    }

    @Test func aBigPhotoIsShrunkToTheServerBudgetOrRefused() async throws {
        let big = ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/heic"))
        let shrunk = RecordingExchange([ok(config(image: 40))] + photo(bytes: 3))
        let composed = try await api(shrunk).compose(text: "", attachments: [big], requestId: "R", threadId: "T", images: Shrinker())
        #expect(composed.hasPrefix("<file name=\"照片\" ref=\"payload:img\""))
        #expect(Data(base64Encoded: try body(shrunk.requests[2])["data"] as? String ?? "") == Data([7, 7, 7]))
        let refused = RecordingExchange([ok(config(image: 40))])
        await #expect(throws: ChatAttachmentProblem.tooLarge) {
            try await api(refused).compose(text: "", attachments: [big], requestId: "R", threadId: "T", images: nil)
        }
        #expect(refused.requests.count == 1)
    }

    @Test func tooManyOrAnOldServerStopBeforeAnythingIsUploaded() async throws {
        let piece = ChatAttachment(name: "a", content: .file(try file("a.txt", "x")))
        let many = RecordingExchange([ok(config(perMessage: 1))])
        await #expect(throws: ChatAttachmentProblem.tooMany(limit: 1)) {
            try await api(many).compose(text: "", attachments: [piece, piece], requestId: "R", threadId: "T", images: nil)
        }
        #expect(many.requests.count == 1)
        let old = RecordingExchange([ok(config(attachments: false))])
        await #expect(throws: ChatAttachmentProblem.serverOutdated) {
            try await api(old).compose(text: "", attachments: [piece], requestId: "R", threadId: "T", images: nil)
        }
        let noFiles = RecordingExchange([ok(#"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,"attachments":{"imageCharacters":1000,"perMessage":3,"messageCharacters":65536}}"#)])
        await #expect(throws: ChatAttachmentProblem.serverOutdated) {
            try await api(noFiles).compose(text: "", attachments: [piece], requestId: "R", threadId: "T", images: nil)
        }
        #expect(noFiles.requests.count == 1)
    }

    @Test func aFileOverTheServerLimitIsRefusedWithBothSizesBeforeAnythingIsUploaded() async throws {
        let big = ChatAttachment(name: "录像.mov", content: .file(try file("录像.mov", String(repeating: "x", count: 11))))
        let exchange = RecordingExchange([ok(config(fileBytes: 10))])
        await #expect(throws: ChatAttachmentProblem.fileTooLarge(bytes: 11, limit: 10)) {
            try await api(exchange).compose(text: "看看", attachments: [big], requestId: "R", threadId: "T", images: nil)
        }
        #expect(exchange.requests.count == 1)
    }

    @Test func aServerThatCannotReadImagesIsNotSentOne() async throws {
        let photo = ChatAttachment(name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/jpeg"))
        let blind = RecordingExchange([ok(config(image: 0))])
        await #expect(throws: ChatAttachmentProblem.imagesUnsupported) {
            try await api(blind).compose(text: "看看", attachments: [photo], requestId: "R", threadId: "T", images: nil)
        }
        #expect(blind.requests.count == 1)
        let refusing = RecordingExchange([ok(config()), ok(#"{"error":{"code":"ATTACHMENT_IMAGE_UNSUPPORTED"}}"#, status: 415)])
        await #expect(throws: ChatAttachmentProblem.imagesUnsupported) {
            try await api(refusing).compose(text: "看看", attachments: [photo], requestId: "R", threadId: "T", images: nil)
        }
        let text = ChatAttachment(name: "笔记.txt", content: .file(try file("笔记.txt", "你好")))
        let textOnly = RecordingExchange([ok(config(image: 0)), begun(), ok(#"{"received":6}"#), done("payload:t", name: "笔记.txt", bytes: 6, kind: "text")])
        let composed = try await api(textOnly).compose(text: "", attachments: [text], requestId: "R", threadId: "T", images: nil)
        #expect(composed.hasPrefix("<file name=\"笔记.txt\" ref=\"payload:t\""))
    }

    @Test func aLongFileGoesUpWholeInServerSizedPiecesAndTheTagIsTheServersAnswer() async throws {
        let body = String(repeating: "2026-11-04 记忆\n", count: 40) + "2026-12-12 最后一条\n"
        let bytes = Data(body.utf8)
        let source = try file("andy-memory-export.md", body)
        let chunk = 200
        var responses = [ok(config(chunkBytes: chunk)), begun(chunk: chunk)]
        var offsets: [Int] = []
        var offset = 0
        while offset < bytes.count {
            offsets.append(offset)
            offset = min(bytes.count, offset + chunk)
            responses.append(ok(#"{"received":\#(offset)}"#))
        }
        responses.append(done("payload:card", name: "andy-memory-export.md", bytes: bytes.count, kind: "text"))
        let exchange = RecordingExchange(responses)
        let stages = StageLog()
        let composed = try await api(exchange).compose(
            text: "从头到尾过一遍",
            attachments: [ChatAttachment(id: "A", name: "andy-memory-export.md", content: .file(source))],
            requestId: "R",
            threadId: "T",
            images: nil
        ) { id, stage in stages.add(id, stage) }
        #expect(composed == "从头到尾过一遍\n\n<file name=\"andy-memory-export.md\" ref=\"payload:card\" bytes=\"\(bytes.count)\" kind=\"text\" original=\"payload:orig\"/>")
        let begin = try JSONSerialization.jsonObject(with: try #require(exchange.requests[1].httpBody)) as? [String: Any]
        #expect(begin?["bytes"] as? Int == bytes.count)
        #expect(begin?["threadId"] as? String == "T")
        #expect(begin?["requestId"] as? String == "R-0")
        #expect(begin?["sha256"] as? String == Hashing.sha256(bytes).map { String(format: "%02x", $0) }.joined())
        var sent = Data()
        for (index, expected) in offsets.enumerated() {
            let body = try JSONSerialization.jsonObject(with: try #require(exchange.requests[2 + index].httpBody)) as? [String: Any]
            #expect(body?["offset"] as? Int == expected)
            let encoded = try #require(body?["data"] as? String)
            sent += try #require(Data(base64Encoded: encoded))
        }
        #expect(sent == bytes)
        #expect(String(decoding: sent, as: UTF8.self).hasSuffix("2026-12-12 最后一条\n"))
        #expect(stages.all.first == .uploading(received: 0, total: bytes.count))
        #expect(stages.all.suffix(2) == [.placing(total: bytes.count), .done(total: bytes.count, placed: true)])
        #expect(Set(stages.ids) == ["A"])
    }

    @Test func anUploadThatWasCutOffPicksUpFromWhereTheServerSaysItGot() async throws {
        let source = try file("a.txt", "0123456789abcdef")
        let exchange = RecordingExchange([
            ok(config()),
            begun(received: 8),
            ok(#"{"received":16}"#),
            done("payload:a", name: "a.txt", bytes: 16, kind: "text"),
        ])
        _ = try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "a.txt", content: .file(source))], requestId: "R", threadId: "T", images: nil)
        let body = try JSONSerialization.jsonObject(with: try #require(exchange.requests[2].httpBody)) as? [String: Any]
        #expect(body?["offset"] as? Int == 8)
        #expect(Data(base64Encoded: body?["data"] as? String ?? "") == Data("89abcdef".utf8))
        #expect(exchange.requests.count == 4)
    }

    @Test func whenTheServerHasADifferentOffsetTheUploadAsksAgainAndContinuesFromThere() async throws {
        let source = try file("a.txt", "0123456789abcdef")
        let exchange = RecordingExchange([
            ok(config()),
            begun(received: 0),
            ok(#"{"error":{"code":"DEVICE_FILE_UPLOAD_OFFSET","received":8}}"#, status: 409),
            begun(received: 8),
            ok(#"{"received":16}"#),
            done("payload:a", name: "a.txt", bytes: 16, kind: "text"),
        ])
        _ = try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "a.txt", content: .file(source))], requestId: "R", threadId: "T", images: nil)
        let body = try JSONSerialization.jsonObject(with: try #require(exchange.requests[4].httpBody)) as? [String: Any]
        #expect(body?["offset"] as? Int == 8)
        #expect(exchange.requests.count == 6)
    }

    @Test func aNetworkFailureMidUploadIsAnUploadFailureThatRetriesByItself() async throws {
        let source = try file("a.txt", "0123456789abcdef")
        let exchange = RecordingExchange([ok(config()), begun(), HTTPExchangeResponse(status: 503, body: Data())])
        await #expect(throws: ChatAttachmentProblem.uploadFailed) {
            try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "a.txt", content: .file(source))], requestId: "R", threadId: "T", images: nil)
        }
        #expect(ChatAttachmentProblem.uploadFailed.retriesByItself)
        #expect(!ChatAttachmentProblem.fileTooLarge(bytes: 2, limit: 1).retriesByItself)
    }

    @Test func aServerThatRefusesTheUploadIsNotRetriedForever() async throws {
        let source = try file("a.txt", "0123456789abcdef")
        for status in [400, 404] {
            let exchange = RecordingExchange([ok(config()), HTTPExchangeResponse(status: status, body: Data(#"{"error":{"code":"DEVICE_REQUEST_INVALID"}}"#.utf8))])
            await #expect(throws: ChatAttachmentProblem.refused) {
                try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "a.txt", content: .file(source))], requestId: "R", threadId: "thread:main", images: nil)
            }
        }
        #expect(!ChatAttachmentProblem.refused.retriesByItself)
        let busy = RecordingExchange([ok(config()), HTTPExchangeResponse(status: 429, body: Data())])
        await #expect(throws: ChatAttachmentProblem.uploadFailed) {
            try await api(busy).compose(text: "", attachments: [ChatAttachment(name: "a.txt", content: .file(source))], requestId: "R", threadId: "thread:main", images: nil)
        }
    }

    @Test func aFileThatDisappearedFromThePhoneSaysItCannotBeReadInsteadOfRetrying() async throws {
        let gone = ChatFileOnDisk(path: try TemporaryFolder().url.appendingPathComponent("gone.txt").path, count: 4)
        let exchange = RecordingExchange([ok(config())])
        await #expect(throws: ChatAttachmentProblem.fileUnreadable) {
            try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "gone.txt", content: .file(gone))], requestId: "R", threadId: "T", images: nil)
        }
    }

    @Test func aPhotoKeepsItsOriginalAlongsideTheShrunkCopyTheModelSees() async throws {
        let original = try file("IMG_0001.heic", String(repeating: "h", count: 12))
        let stages = StageLog()
        let exchange = RecordingExchange([
            ok(config(image: 40)),
        ] + photo(bytes: 3) + [
            begun(chunk: 64),
            ok(#"{"received":12}"#),
            done("payload:unused-card", name: "IMG_0001.heic", bytes: 12, kind: "file", original: "payload:heic"),
        ])
        let composed = try await api(exchange).compose(
            text: "",
            attachments: [ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/jpeg", original: original))],
            requestId: "R",
            threadId: "T",
            images: Shrinker()
        ) { id, stage in stages.add(id, stage) }
        #expect(stages.all == [.uploading(received: 0, total: 15), .uploading(received: 0, total: 15), .uploading(received: 3, total: 15), .uploading(received: 3, total: 15), .uploading(received: 15, total: 15), .done(total: 15, placed: true)])
        #expect(composed == "<file name=\"照片\" ref=\"payload:img\" bytes=\"12\" kind=\"image\" original=\"payload:heic\"/>")
        let begin = try JSONSerialization.jsonObject(with: try #require(exchange.requests[4].httpBody)) as? [String: Any]
        #expect(begin?["requestId"] as? String == "R-0-original")
        #expect(begin?["as"] == nil)
        #expect(begin?["name"] as? String == "IMG_0001.heic")
    }

    @Test func aPhotoCutOffPartWayPicksUpWhereItStoppedInsteadOfStartingOver() async throws {
        let picture = Data(0..<16)
        let chosen = ChatAttachment(name: "照片", content: .image(data: picture, mimeType: "image/jpeg"))
        let cut = RecordingExchange([ok(config()), begun(), ok(#"{"received":8}"#), HTTPExchangeResponse(status: 503, body: Data())])
        await #expect(throws: ChatAttachmentProblem.uploadFailed) {
            try await api(cut).compose(text: "", attachments: [chosen], requestId: "R", threadId: "T", images: nil)
        }
        let resumed = RecordingExchange([
            ok(config()),
            begun(received: 8),
            ok(#"{"received":16}"#),
            ok(#"{"ref":"payload:img","original":null,"name":"照片","bytes":16,"kind":"image","placed":false}"#, status: 201),
        ])
        _ = try await api(resumed).compose(text: "", attachments: [chosen], requestId: "R", threadId: "T", images: nil)
        #expect(try body(resumed.requests[1])["requestId"] as? String == body(cut.requests[1])["requestId"] as? String)
        #expect(Data(base64Encoded: try body(resumed.requests[2])["data"] as? String ?? "") == picture.suffix(8))
    }

    @Test(arguments: [413, 422]) func aPieceTheServerRefusesIsNeverReportedAsAFileThatIsTooBig(_ status: Int) async throws {
        let photo = ChatAttachment(name: "截图", content: .image(data: Data([1, 2, 3]), mimeType: "image/png", original: try file("a.png", "0123456789")))
        let exchange = RecordingExchange([ok(config()), begun(), HTTPExchangeResponse(status: status, body: Data(#"{"error":{"code":"DEVICE_BODY_TOO_LARGE"}}"#.utf8))])
        await #expect(throws: ChatAttachmentProblem.refused) {
            try await api(exchange).compose(text: "这是什么", attachments: [photo], requestId: "R", threadId: "T", images: nil)
        }
    }

    @Test(arguments: [UInt8(0xFF), 0x3F, 0x00]) func aFullPieceOfAnyContentFitsInOneServerRequest(_ byte: UInt8) throws {
        let bodyLimit = 1_048_576
        let pieceBytes = (bodyLimit - 512) / 4 * 3
        let body = try DeviceAPI.fileChunkBody(uploadId: String(repeating: "c", count: 40), offset: 209_715_200, data: Data(repeating: byte, count: pieceBytes))
        #expect(body.count <= bodyLimit)
    }

    @Test func piecesStartSmallGrowOnAFastConnectionAndShrinkOnASlowOne() {
        var pace = UploadPace(limit: 786_048)
        #expect(pace.pieceBytes == 131_072)
        for _ in 0..<5 { pace.sent(in: .milliseconds(300)) }
        #expect(pace.pieceBytes == 786_048)
        pace.sent(in: .seconds(4))
        #expect(pace.pieceBytes == 786_048)
        for _ in 0..<5 { pace.sent(in: .seconds(12)) }
        #expect(pace.pieceBytes == 131_072)
        #expect(UploadPace(limit: 8).pieceBytes == 8)
    }

    @Test func aStalledPieceGivesUpWithinSecondsSoItCanBeResumed() async throws {
        let exchange = RecordingExchange([ok(config())] + photo(bytes: 3))
        _ = try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/jpeg"))], requestId: "R", threadId: "T", images: nil)
        #expect(exchange.requests[2].timeoutInterval == 20)
    }

    @Test func theShelfKeepsAPickedFileUntilItIsReleasedEvenWithSlashesInItsId() throws {
        let shelf = ChatFileShelf(directory: try TemporaryFolder().url)
        let picked = try TemporaryFolder().url.appendingPathComponent("合同.docx")
        try Data("docx".utf8).write(to: picked)
        let kept = try shelf.keep(copyOf: picked, id: "recent-photo:ABC/L0/001")
        try FileManager.default.removeItem(at: picked)
        #expect(kept.count == 4)
        #expect(try kept.read(offset: 1, length: 2) == Data("oc".utf8))
        #expect(kept.path.hasSuffix("合同.docx"))
        shelf.release("recent-photo:ABC/L0/001")
        #expect(!FileManager.default.fileExists(atPath: kept.path))
    }

    @Test func cleaningTheShelfAtLaunchSparesFilesPickedSinceButDropsLeftoversFromEarlierLaunches() throws {
        let folder = try TemporaryFolder().url
        let shelf = ChatFileShelf(directory: folder)
        let leftover = folder.appendingPathComponent("from-last-launch", isDirectory: true)
        try FileManager.default.createDirectory(at: leftover, withIntermediateDirectories: true)
        try Data("old".utf8).write(to: leftover.appendingPathComponent("old.md"))
        let picked = try shelf.keep(Data("new".utf8), named: "导出.md", id: "F1")
        shelf.prune(keeping: [])
        #expect(FileManager.default.fileExists(atPath: picked.path))
        #expect(!FileManager.default.fileExists(atPath: leftover.path))
        shelf.release("F1")
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("F1", isDirectory: true), withIntermediateDirectories: true)
        shelf.prune(keeping: [])
        #expect(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("F1").path))
    }

    @Test func sizesReadLikeTheServerCardAndThePrototype() {
        #expect(ChatFileSize.text(209_715_200) == "200 MB")
        #expect(ChatFileSize.text(2_537_652).hasPrefix("2.4"))
        #expect(ChatFileSize.text(57).hasPrefix("57 "))
        #expect(ChatFileSize.text(1023).filter(\.isNumber) == "1023")
        #expect(ChatFileSize.text(1024) == "1 KB")
        #expect(ChatFileSize.pair(1_258_291, of: 2_516_582) == "1.2 / 2.4 MB")
        #expect(ChatFileSize.pair(0, of: 2_516_582) == "0 / 2.4 MB")
        #expect(ChatFileSize.pair(131_072, of: 524_288) == "128 / 512 KB")
    }

    @Test func aPhotoWithoutAKnownOriginalSizeReportsTheBytesItWasPickedWith() async throws {
        let exchange = RecordingExchange([ok(config(image: 40))] + photo(bytes: 3))
        let composed = try await api(exchange).compose(
            text: "",
            attachments: [ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/jpeg"))],
            requestId: "R",
            threadId: "T",
            images: Shrinker()
        )
        #expect(composed == "<file name=\"照片\" ref=\"payload:img\" bytes=\"200\" kind=\"image\"/>")
    }

    @Test func aServerWhoseConfigHasNoAttachmentLimitsDoesNotOfferThePlusButton() throws {
        let decoder = JSONDecoder()
        #expect(try decoder.decode(DeviceConfiguration.self, from: Data(config(attachments: false).utf8)).acceptsChatAttachments == false)
        #expect(try decoder.decode(DeviceConfiguration.self, from: Data(config().utf8)).acceptsChatAttachments == true)
    }

    @Test func theFileLimitComesFromTheServerNotTheApp() {
        let limits = AttachmentLimits(imageCharacters: 1, perMessage: 1, messageCharacters: 1, fileBytes: 1024, chunkBytes: 8)
        #expect(ChatAttachmentPlanner.fileProblem(bytes: 1024, limits: limits) == nil)
        #expect(ChatAttachmentPlanner.fileProblem(bytes: 1025, limits: limits) == .fileTooLarge(bytes: 1025, limit: 1024))
        #expect(ChatAttachmentPlanner.fileProblem(bytes: nil, limits: limits) == .fileUnreadable)
        let old = AttachmentLimits(imageCharacters: 1, perMessage: 1, messageCharacters: 1, fileBytes: nil, chunkBytes: nil)
        #expect(ChatAttachmentPlanner.fileProblem(bytes: 1, limits: old) == .serverOutdated)
    }

    @Test func theChatListPreviewHidesTheTags() {
        #expect(MessageAttachments.preview("<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>") == "照片")
        #expect(MessageAttachments.preview("这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>") == "这是哪")
        #expect(MessageAttachments.preview("写 <file 标签 /> 的教程") == "写 <file 标签 /> 的教程")
    }

    @Test func withoutAttachmentsNothingIsAskedOfTheServer() async throws {
        let exchange = RecordingExchange([])
        #expect(try await api(exchange).compose(text: "你好", attachments: [], requestId: "R", threadId: "T", images: nil) == "你好")
        #expect(exchange.requests.isEmpty)
    }

    @Test func theBubbleShowsTheTextAndTheAttachmentNamesButNotTheTags() {
        let text = "这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"26\" kind=\"image\"/>\n\n<file name=\"我现在的位置\" ref=\"payload:loc\" bytes=\"30\" kind=\"file\" original=\"\"/>"
        let shown = MessageAttachments.shown(text)
        #expect(shown.text == "这是哪")
        #expect(shown.attachments == [ShownAttachment(name: "照片", kind: .image, ref: "payload:img", bytes: 26), ShownAttachment(name: "我现在的位置", kind: .file, ref: "payload:loc", bytes: 30)])
        #expect(MessageAttachments.shown("写 <file 标签 /> 的教程").attachments.isEmpty)
        #expect(MessageAttachments.shown("写 <file 标签 /> 的教程").text == "写 <file 标签 /> 的教程")
    }
}

final class StageLog: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(String, ChatFileStage)] = []

    func add(_ id: String, _ stage: ChatFileStage) {
        lock.withLock { entries.append((id, stage)) }
    }

    var all: [ChatFileStage] { lock.withLock { entries.map(\.1) } }
    var ids: [String] { lock.withLock { entries.map(\.0) } }
}
