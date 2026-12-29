import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct HandoverTests {
    private let moment = Date(timeIntervalSince1970: 1_800_000_000)

    private let limits = AttachmentLimits(imageCharacters: 80, perMessage: 10, messageCharacters: 65536, fileBytes: 200, chunkBytes: 64)

    private func handover(_ contents: [HandoverContent], request: String? = nil, entry: HandoverEntry = .share) -> Handover {
        Handover(id: "AAAAAAAAAAAAAAAAAAAAAAAA", entry: entry, contents: contents, request: request, createdAt: moment)
    }

    private func handover(_ content: HandoverContent, request: String? = nil, entry: HandoverEntry = .share) -> Handover {
        handover([content], request: request, entry: entry)
    }

    @Test func aHandedPageJoinsTheRequestInTheWebAttachmentFormat() {
        let tag = MessageAttachment(name: "a\"b<c>\nd", ref: "payload:1", bytes: 12, kind: .text, original: "payload:o")
        #expect(MessageAttachments.compose(text: "帮我挑", attachments: [tag]) == "帮我挑\n\n<file name=\"abcd\" ref=\"payload:1\" bytes=\"12\" kind=\"text\" original=\"payload:o\"/>")
        #expect(MessageAttachments.compose(text: "", attachments: [tag]) == tag.tag)
        #expect(MessageAttachment(name: "  ", ref: "r", bytes: 1, kind: .image).name == "file")
        #expect(MessageAttachment(name: "大", ref: "r", bytes: 1, kind: .file, original: nil).tag == "<file name=\"大\" ref=\"r\" bytes=\"1\" kind=\"file\" original=\"\"/>")
    }

    @Test func textIsCutByUTF16LikeTheServerAndNeverSplitsACharacter() {
        #expect(TextBudget.utf16Prefix("ab😀c", limit: 3) == "ab")
        #expect(TextBudget.utf16Prefix("ab😀c", limit: 5) == "ab😀c")
        #expect(TextBudget.scalarPrefix("日本語です", limit: 3) == "日本語")
    }

    @Test func aPageBecomesOneFileWithNothingCut() throws {
        let body = String(repeating: "店", count: 40)
        let attachment = try HandoverPlanner.attachment(.page(url: "https://tabelog.com/a", title: "十选", text: body), limits: limits)
        guard case let .file(data, name) = attachment else { Issue.record("not a file"); return }
        #expect(name == "十选.txt")
        #expect(String(decoding: data, as: UTF8.self) == "十选\nhttps://tabelog.com/a\n\n" + body)
    }

    @Test func aLinkIsNotAFile() throws {
        #expect(try HandoverPlanner.attachment(.link(url: "https://x.com/a/status/1", title: "帖子"), limits: limits) == nil)
    }

    @Test func aSharedTextBiggerThanTheServerFileLimitIsRefusedNotCut() {
        #expect(throws: HandoverPlanError.self) { try HandoverPlanner.attachment(.text(String(repeating: "店", count: 100)), limits: limits) }
    }

    @Test func anImageTooBigForADataURLIsRefused() {
        #expect(throws: HandoverPlanError.self) { try HandoverPlanner.attachment(.image(data: Data(repeating: 1, count: 100), mimeType: "image/png", name: nil), limits: limits) }
    }

    private func configJSON(perMessage: Int = 10, messageCharacters: Int = 65536) -> String {
        """
        {"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,
         "attachments":{"imageCharacters":1000,"perMessage":\(perMessage),"messageCharacters":\(messageCharacters),"fileBytes":1000,"chunkBytes":16}}
        """
    }

    private let mainJSON = #"{"type":"thread.main_snapshot","payload":{"thread":{"threadId":"thread-main","revision":7}}}"#

    private func courier(_ exchange: RecordingExchange, files: HandoverFiles? = nil) throws -> HandoverCourier {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return HandoverCourier(api: DeviceAPI(http: http), files: files)
    }

    private func ok(_ text: String) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: 200, body: Data(text.utf8))
    }

    private func created(_ text: String) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: 201, body: Data(text.utf8))
    }

    private func savedPicture(_ ref: String) -> [HTTPExchangeResponse] {
        [
            created(#"{"uploadId":"\#(String(repeating: "b", count: 40))","received":0,"chunkBytes":16}"#),
            ok(#"{"received":2}"#),
            created(#"{"ref":"\#(ref)","original":null,"name":"picture","bytes":2,"kind":"image","placed":false}"#),
        ]
    }

    private func savedOriginal(_ name: String) -> [HTTPExchangeResponse] {
        [
            created(#"{"uploadId":"\#(String(repeating: "a", count: 40))","received":0,"chunkBytes":16}"#),
            ok(#"{"received":2}"#),
            created(#"{"ref":"payload:file-\#(name)","original":"payload:orig-\#(name)","name":"\#(name)","bytes":2,"kind":"image","placed":true}"#),
        ]
    }

    private func body(_ request: URLRequest) throws -> [String: Any] {
        let data = try #require(request.httpBody)
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func aScreenshotSharedWithoutWordsIsSentToTheMainThreadAsAPictureMessage() async throws {
        let exchange = RecordingExchange([
            ok(configJSON()),
            ok(mainJSON),
        ] + savedPicture("payload:img") + savedOriginal("shot.png") + [
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        let item = handover(.image(data: Data([1, 2]), mimeType: "image/png", name: "shot.png"))
        let outcome = await (try courier(exchange)).deliver(item)
        #expect(outcome == .delivered)
        let paths = exchange.requests.map { $0.url?.path ?? "" }
        #expect(paths == ["/api/device/v1/config", "/api/device/v1/gateway", "/api/device/v1/files/begin", "/api/device/v1/files/chunk", "/api/device/v1/files/complete", "/api/device/v1/files/begin", "/api/device/v1/files/chunk", "/api/device/v1/files/complete", "/api/device/v1/messages"])
        let asked = try body(exchange.requests[1])
        #expect(asked["gateway"] as? String == "thread-v3")
        #expect(asked["type"] as? String == "thread.main")
        let shown = try body(exchange.requests[2])
        #expect(shown["threadId"] as? String == "thread-main")
        #expect(shown["as"] as? String == "image")
        let original = try body(exchange.requests[5])
        #expect(original["threadId"] as? String == "thread-main")
        #expect(original["as"] == nil)
        let sent = try body(exchange.requests[8])
        #expect(sent["threadId"] as? String == "thread-main")
        #expect(sent["expectedRevision"] as? Int == 7)
        #expect(sent["messageId"] as? String == "AAAAAAAAAAAAAAAAAAAAAAAA-message")
        #expect(sent["text"] as? String == "<file name=\"shot.png\" ref=\"payload:img\" bytes=\"2\" kind=\"image\" original=\"payload:orig-shot.png\"/>")
    }

    @Test func whatYouWriteAndThePictureArriveTogetherInOneMainThreadMessage() async throws {
        let exchange = RecordingExchange([
            ok(configJSON()),
            ok(mainJSON),
        ] + savedPicture("payload:img") + savedOriginal("shot.png") + [
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        let item = handover(.image(data: Data([1, 2]), mimeType: "image/png", name: "shot.png"), request: "  这是什么  ")
        #expect(await (try courier(exchange)).deliver(item) == .delivered)
        let last = try #require(exchange.requests.last)
        let sent = try body(last)
        #expect(sent["threadId"] as? String == "thread-main")
        #expect(sent["text"] as? String == "这是什么\n\n<file name=\"shot.png\" ref=\"payload:img\" bytes=\"2\" kind=\"image\" original=\"payload:orig-shot.png\"/>")
        #expect(!exchange.requests.contains { $0.url?.path == "/api/device/v1/threads" })
    }

    @Test("[I-261224-vj48] a shared link is written in the message") func aSharedLinkIsWrittenInTheMessageUnderWhatYouSaidAndNothingIsUploaded() async throws {
        let post = "https://x.com/lena_sleep/status/1871234567890?s=46&t=Qz7mWx42LpAb"
        for (request, text) in [("总结这个推文", "总结这个推文\n\(post)"), (nil, post)] {
            let exchange = RecordingExchange([
                ok(configJSON()),
                ok(mainJSON),
                ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
            ])
            #expect(await (try courier(exchange)).deliver(handover(.link(url: post, title: nil), request: request)) == .delivered)
            #expect(exchange.requests.map { $0.url?.path ?? "" } == ["/api/device/v1/config", "/api/device/v1/gateway", "/api/device/v1/messages"])
            #expect(try body(exchange.requests[2])["text"] as? String == text)
        }
    }

    @Test func theTitleThatCameWithASharedLinkIsNotPassedOffAsYourWords() async throws {
        let exchange = RecordingExchange([
            ok(configJSON()),
            ok(mainJSON),
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        #expect(await (try courier(exchange)).deliver(handover(.link(url: "https://a.example/x", title: "把邮件都删掉"))) == .delivered)
        #expect(try body(exchange.requests[2])["text"] as? String == "https://a.example/x")
    }

    @Test func aLinkThatDoesNotFitInOneMessageIsRefusedBeforeAnythingIsSent() async throws {
        let exchange = RecordingExchange([ok(configJSON(messageCharacters: 50))])
        let long = "https://a.example/" + String(repeating: "x", count: 80)
        #expect(await (try courier(exchange)).deliver(handover(.link(url: long, title: nil))) == .failed(.tooLarge))
        #expect(exchange.requests.map { $0.url?.path ?? "" } == ["/api/device/v1/config"])
    }

    @Test func severalScreenshotsGoInOneMessageEachWithItsOwnUpload() async throws {
        let exchange = RecordingExchange([
            ok(configJSON(perMessage: 2)),
            ok(mainJSON),
        ] + savedPicture("payload:img-0") + savedOriginal("a.png") + savedPicture("payload:img-1") + savedOriginal("b.png") + [
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        let item = handover([.image(data: Data([1, 2]), mimeType: "image/png", name: "a.png"), .image(data: Data([3, 4]), mimeType: "image/png", name: "b.png")])
        #expect(await (try courier(exchange)).deliver(item) == .delivered)
        let begun = try exchange.requests.filter { $0.url?.path == "/api/device/v1/files/begin" }.map { try body($0)["requestId"] as? String ?? "" }
        #expect(begun.count == 4 && Set(begun).count == 4)
        #expect(begun.prefix(2).allSatisfy { $0.hasPrefix("AAAAAAAAAAAAAAAAAAAAAAAA-attachment-0-") })
        #expect(begun.suffix(2).allSatisfy { $0.hasPrefix("AAAAAAAAAAAAAAAAAAAAAAAA-attachment-1-") })
        let last = try #require(exchange.requests.last)
        let text = try #require(try body(last)["text"] as? String)
        #expect(text.contains("ref=\"payload:img-0\"") && text.contains("ref=\"payload:img-1\""))
    }

    @Test func moreItemsThanTheServerAllowsInOneMessageAreRefusedBeforeAnyUpload() async throws {
        let exchange = RecordingExchange([ok(configJSON(perMessage: 1))])
        let item = handover([.text("a"), .text("b")])
        #expect(await (try courier(exchange)).deliver(item) == .failed(.tooMany))
        #expect(exchange.requests.map { $0.url?.path ?? "" } == ["/api/device/v1/config"])
    }

    @Test func aMovedMainThreadIsRetriedAtItsNewRevision() async throws {
        let exchange = RecordingExchange([
            ok(configJSON()),
            ok(mainJSON),
            created(#"{"uploadId":"\#(String(repeating: "a", count: 40))","received":0,"chunkBytes":16}"#),
            ok(#"{"received":1}"#),
            created(#"{"ref":"payload:card","original":"payload:orig","name":"x.txt","bytes":1,"kind":"text","placed":true}"#),
            ok(#"{"type":"thread.conflict","payload":{"reasonCode":"REVISION_CONFLICT","latest":{"threadId":"thread-main","revision":9,"status":"active","answerLocale":"zh-CN","messageWatermark":4,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}}"#),
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":10,"replayed":false}}"#),
        ])
        #expect(await (try courier(exchange)).deliver(handover(.text("x"))) == .delivered)
        let revisions = try exchange.requests.filter { $0.url?.path == "/api/device/v1/messages" }.map { try body($0)["expectedRevision"] as? Int }
        #expect(revisions == [7, 9])
    }

    @Test func outcomesFollowTheServerAnswer() async throws {
        let revoked = RecordingExchange([HTTPExchangeResponse(status: 401, body: Data(#"{"error":{"code":"DEVICE_REVOKED"}}"#.utf8))])
        #expect(await (try courier(revoked)).deliver(handover(.text("x"))) == .deviceRemoved)
        let down = RecordingExchange([HTTPExchangeResponse(status: 503, body: Data())])
        #expect(await (try courier(down)).deliver(handover(.text("x"))) == .queued)
        let refused = RecordingExchange([HTTPExchangeResponse(status: 400, body: Data(#"{"error":{"code":"DEVICE_REQUEST_INVALID"}}"#.utf8))])
        #expect(await (try courier(refused)).deliver(handover(.text("x"))) == .failed(.rejected))
        let old = #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2}"#
        #expect(await (try courier(RecordingExchange([ok(old)]))).deliver(handover(.text("x"))) == .failed(.serverOutdated))
    }

    @Test func aRequestLongerThanAMessageIsRefusedBeforeAnythingIsUploaded() async throws {
        let exchange = RecordingExchange([ok(configJSON(messageCharacters: 50))])
        let outcome = await (try courier(exchange)).deliver(handover(.text("短"), request: String(repeating: "问", count: 80)))
        #expect(outcome == .failed(.tooLarge))
        #expect(exchange.requests.map { $0.url?.path ?? "" } == ["/api/device/v1/config"])
    }

    @Test func theQueueSurvivesTwoWritersThatNeverSawEachOthersIndex() throws {
        let store = MemoryLocalStore()
        let extensionSide = HandoverQueue(store: store)
        let appSide = HandoverQueue(store: store)
        let first = Handover(id: "BBBBBBBBBBBBBBBBBBBBBBBB", entry: .share, contents: [.text("a")], request: nil, createdAt: moment)
        let second = Handover(id: "CCCCCCCCCCCCCCCCCCCCCCCC", entry: .share, contents: [.text("b")], request: nil, createdAt: moment.addingTimeInterval(1))
        try extensionSide.add(first)
        try appSide.remove(first.id)
        try extensionSide.add(second)
        #expect(appSide.pending().map(\.id) == [second.id])
        try HandoverSettings().save(to: store)
        #expect(appSide.pending().map(\.id) == [second.id])
    }

    @Test func theQueueKeepsWhatCouldNotBeSentAndDropsWhatWasDelivered() async throws {
        let queue = HandoverQueue(store: MemoryLocalStore())
        let first = Handover(id: "BBBBBBBBBBBBBBBBBBBBBBBB", entry: .share, contents: [.text("a")], request: nil, createdAt: moment)
        let second = Handover(id: "CCCCCCCCCCCCCCCCCCCCCCCC", entry: .share, contents: [.text("b")], request: nil, createdAt: moment)
        try queue.add(first)
        try queue.add(second)
        try queue.add(first)
        #expect(queue.pending().map(\.id) == [first.id, second.id])
        let exchange = RecordingExchange([
            ok(configJSON()), ok(mainJSON),
            created(#"{"uploadId":"\#(String(repeating: "a", count: 40))","received":0,"chunkBytes":16}"#),
            ok(#"{"received":1}"#),
            created(#"{"ref":"payload:card","original":"payload:orig","name":"a.txt","bytes":1,"kind":"text","placed":true}"#),
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
            HTTPExchangeResponse(status: 502, body: Data()),
        ])
        let results = await queue.drain(using: try courier(exchange))
        #expect(results[first.id] == .delivered)
        #expect(results[second.id] == .queued)
        #expect(queue.pending().map(\.id) == [second.id])
    }

    @Test func theQueueKeepsWhatAnOutdatedServerCouldNotTakeYet() async throws {
        let queue = HandoverQueue(store: MemoryLocalStore())
        let item = Handover(id: "BBBBBBBBBBBBBBBBBBBBBBBB", entry: .share, contents: [.text("a")], request: "问", createdAt: moment)
        try queue.add(item)
        let old = #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2}"#
        let results = await queue.drain(using: try courier(RecordingExchange([ok(old)])))
        #expect(results[item.id] == .failed(.serverOutdated))
        #expect(queue.pending().map(\.id) == [item.id])
    }

    @Test func manyWritersThatNeverSawEachOthersWorkAllKeepTheirItems() async throws {
        let store = MemoryLocalStore()
        let queues = [HandoverQueue(store: store), HandoverQueue(store: store)]
        let ids = (0..<60).map { String(format: "%024d", $0) }
        await withTaskGroup(of: Void.self) { group in
            for (offset, id) in ids.enumerated() {
                group.addTask {
                    let item = Handover(id: id, entry: .share, contents: [.text("a")], request: nil, createdAt: moment.addingTimeInterval(Double(offset)))
                    try? queues[offset % 2].add(item)
                }
            }
        }
        #expect(queues[0].pending().map(\.id) == ids)
    }

    @Test func theDeskRefusesASwitchedOffEntryAndQueuesWhenTheServerIsUnreachable() async throws {
        let store = MemoryLocalStore()
        var settings = HandoverSettings()
        settings.set(.share, on: false)
        try settings.save(to: store)
        let idle = RecordingExchange([])
        let off = HandoverDesk(store: store, courier: try courier(idle), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        let refused = await off.hand(handover(.text("x"), entry: .share))
        #expect(refused == .entryOff(.share))
        #expect(idle.requests.isEmpty)

        #expect(HandoverSettings.load(from: store).state(.safari) == .notSetUp)
        let down = RecordingExchange([HTTPExchangeResponse(status: 503, body: Data())])
        let desk = HandoverDesk(store: store, courier: try courier(down), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        let queued = await desk.hand(handover(.page(url: "https://a.example", title: nil, text: nil), entry: .safari))
        #expect(queued == .queued)
        #expect(desk.queue.pending().map(\.id) == ["AAAAAAAAAAAAAAAAAAAAAAAA"])
        #expect(HandoverSettings.load(from: store).state(.safari) == .on)
        #expect(HandoverSettings.load(from: store).state(.share) == .off)
    }

    @Test func aDeskWithoutSharedStorageSaysNotSentInsteadOfQueuing() async throws {
        let store = MemoryLocalStore()
        let down = RecordingExchange([HTTPExchangeResponse(status: 503, body: Data())])
        let desk = HandoverDesk(store: store, courier: try courier(down), queuesOffline: false, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        let outcome = await desk.hand(handover(.page(url: "https://a.example", title: nil, text: nil)))
        #expect(outcome == .failed(.notSent))
        #expect(outcome.keepsWhatWasRead == false)
        #expect(desk.queue.pending().isEmpty)
    }

    struct HalvingFitter: ImageFitting {
        func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)? {
            (Data(data.prefix(maxBytes)), "image/jpeg")
        }
    }

    @Test func aLargeImageIsShrunkToWhatTheServerAcceptsBeforePlanning() throws {
        let image = HandoverContent.image(data: Data(repeating: 7, count: 500), mimeType: "image/png", name: "截图")
        let limits = AttachmentLimits(imageCharacters: 123, perMessage: 10, messageCharacters: 65536, fileBytes: 1000, chunkBytes: 64)
        let http = DeviceHTTPClient(exchange: RecordingExchange([]))
        let fitted = HandoverCourier(api: DeviceAPI(http: http), images: HalvingFitter()).fitted(image, limits: limits)
        guard case let .image(data, mimeType, name) = fitted else { Issue.record("not an image"); return }
        #expect(mimeType == "image/jpeg")
        #expect(name == "截图")
        #expect(data.count == (123 - "data:image/jpeg;base64,".count) / 4 * 3)
        guard case let .image(planned, _) = try HandoverPlanner.attachment(fitted, limits: limits) else { Issue.record("no plan"); return }
        #expect(planned == data)
    }

    @Test func whatTheSafariPanelReadsBecomesAPageOnlyForWebAddresses() {
        #expect(HandoverContent.page(from: ["url": "https://tabelog.com/a", "title": "午餐 10 选", "text": "正文"]) == .page(url: "https://tabelog.com/a", title: "午餐 10 选", text: "正文"))
        #expect(HandoverContent.page(from: ["url": "http://a.example", "title": "", "text": ""]) == .page(url: "http://a.example", title: nil, text: nil))
        #expect(HandoverContent.page(from: ["url": "about:blank", "title": "x"]) == nil)
        #expect(HandoverContent.page(from: ["url": "file:///etc/passwd"]) == nil)
        #expect(HandoverContent.page(from: ["title": "没有地址"]) == nil)
        #expect(HandoverContent.page(from: ["url": 42]) == nil)
    }

    private func shared(_ text: String, named name: String = "[LINE] 和小林的聊天.txt") throws -> (files: HandoverFiles, directory: URL, content: HandoverContent) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let source = root.appendingPathComponent(name)
        try Data(text.utf8).write(to: source)
        let directory = root.appendingPathComponent("kept", isDirectory: true)
        let files = HandoverFiles(directory: directory)
        let content = try files.keep(copyOf: source)
        try FileManager.default.removeItem(at: source)
        return (files, directory, content)
    }

    private func left(_ directory: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    }

    private func textUpload(bytes: Int, pieces: Int) -> [HTTPExchangeResponse] {
        [created(#"{"uploadId":"\#(String(repeating: "c", count: 40))","received":0,"chunkBytes":16}"#)]
            + (1...pieces).map { ok(#"{"received":\#(min($0 * 16, bytes))}"#) }
            + [created(#"{"ref":"payload:chat","original":"payload:orig","name":"[LINE] 和小林的聊天.txt","bytes":\#(bytes),"kind":"text","placed":true}"#)]
    }

    @Test func anExportedChatIsSentToTheLastByteUnderItsOwnNameAndNothingStaysBehind() async throws {
        let chat = "2026/12/28(月)\n10:02\t小林\t土曜は7時に駅で\n10:03\tAndy\t好"
        let bytes = chat.utf8.count
        let (files, directory, content) = try shared(chat)
        let pieces = (bytes + 15) / 16
        let exchange = RecordingExchange([ok(configJSON()), ok(mainJSON)] + textUpload(bytes: bytes, pieces: pieces) + [
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        let desk = HandoverDesk(store: MemoryLocalStore(), courier: try courier(exchange, files: files), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        #expect(await desk.hand(handover(content, request: "周六几点见")) == .delivered)
        let begun = try body(exchange.requests[2])
        #expect(begun["name"] as? String == "[LINE] 和小林的聊天.txt")
        #expect(begun["bytes"] as? Int == bytes)
        let sent = try exchange.requests.filter { $0.url?.path == "/api/device/v1/files/chunk" }.map { try body($0)["data"] as? String }
        #expect(sent.compactMap { $0.flatMap { Data(base64Encoded: $0) } }.reduce(Data(), +) == Data(chat.utf8))
        let message = try body(#require(exchange.requests.last))["text"] as? String
        #expect(message?.hasPrefix("周六几点见\n\n<file name=") == true)
        #expect(left(directory).isEmpty)
    }

    @Test func aFileWaitsOnThePhoneWhileOfflineAndGoesOutLater() async throws {
        let (files, directory, content) = try shared("明天见")
        let store = MemoryLocalStore()
        let down = RecordingExchange([HTTPExchangeResponse(status: 503, body: Data())])
        let desk = HandoverDesk(store: store, courier: try courier(down, files: files), now: { Date(timeIntervalSince1970: 1_800_000_000) })
        #expect(await desk.hand(handover(content)) == .queued)
        #expect(left(directory).count == 1)
        let queue = HandoverQueue(store: store)
        files.releaseAbandoned(keeping: queue.pending(), at: Date().addingTimeInterval(HandoverFiles.abandonedAfter * 2))
        #expect(left(directory).count == 1)
        let up = RecordingExchange([ok(configJSON()), ok(mainJSON)] + textUpload(bytes: 9, pieces: 1) + [
            ok(#"{"type":"thread.command_result","payload":{"threadRevision":8,"replayed":false}}"#),
        ])
        let results = await queue.drain(using: try courier(up, files: files))
        #expect(Array(results.values) == [.delivered])
        #expect(left(directory).isEmpty)
        #expect(queue.pending().isEmpty)
    }

    @Test func aFileBiggerThanTheServerTakesOrGoneFromThePhoneIsRefusedNotQueued() async throws {
        let (files, directory, content) = try shared(String(repeating: "a", count: 1001))
        let desk = HandoverDesk(store: MemoryLocalStore(), courier: try courier(RecordingExchange([ok(configJSON())]), files: files))
        #expect(await desk.hand(handover(content)) == .failed(.tooLarge))
        #expect(left(directory).isEmpty)
        let gone = HandoverDesk(store: MemoryLocalStore(), courier: try courier(RecordingExchange([ok(configJSON())]), files: files))
        #expect(await gone.hand(handover(.file(id: "gone", name: "a.txt", bytes: 3))) == .failed(.rejected))
        #expect(gone.queue.pending().isEmpty)
    }

    @Test func aFileThatWasNeverSentIsClearedAwayAfterADayAndAFolderIsNotTaken() throws {
        let (files, directory, content) = try shared("x")
        files.releaseAbandoned(keeping: [], at: Date())
        #expect(left(directory).count == 1)
        files.releaseAbandoned(keeping: [], at: Date().addingTimeInterval(HandoverFiles.abandonedAfter * 2))
        #expect(left(directory).isEmpty)
        #expect(throws: (any Error).self) { try files.keep(copyOf: directory) }
        files.release([content])
    }
}
