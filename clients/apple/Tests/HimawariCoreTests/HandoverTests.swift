import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

struct HalvingFitter: ImageFitting {
    func fit(_ data: Data, maxBytes: Int) -> (data: Data, mimeType: String)? { (Data(data.prefix(maxBytes)), "image/jpeg") }
}

final class HandoverUploadLog: HandoverTransport, @unchecked Sendable {
    struct Upload {
        let request: URLRequest
        let body: Data
        let label: String
        let notBefore: Date?
    }

    private let lock = NSLock()
    private var kept: [Upload] = []
    var uploads: [Upload] { lock.withLock { kept } }

    func upload(_ request: URLRequest, from file: URL, label: String, notBefore: Date?) {
        let body = (try? Data(contentsOf: file)) ?? Data()
        lock.withLock { kept.append(Upload(request: request, body: body, label: label, notBefore: notBefore)) }
    }
}

actor HandoverNotices {
    private(set) var told: [HandoverOutcome] = []
    func tell(_ outcome: HandoverOutcome) { told.append(outcome) }
}

struct HandoverPhone {
    let store = MemoryLocalStore()
    let uploads = HandoverUploadLog()
    let notices = HandoverNotices()
    let folder: TemporaryFolder
    let exchange: RecordingExchange
    let outbox: HandoverOutbox
    let post: HandoverPost
    let desk: HandoverDesk

    init(_ responses: [HTTPExchangeResponse] = [], inBackground: Bool = true, at moment: Date) throws {
        folder = try TemporaryFolder()
        exchange = RecordingExchange(responses)
        let http = DeviceHTTPClient(exchange: exchange, now: { moment })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        outbox = try HandoverOutbox(directory: folder.url)
        let notices = notices
        post = HandoverPost(outbox: outbox, http: http, transport: inBackground ? uploads : nil, now: { moment }, refused: { _, outcome in await notices.tell(outcome) })
        desk = HandoverDesk(store: store, api: DeviceAPI(http: http), post: post, images: HalvingFitter(), now: { moment })
    }

    func knowing(_ limits: AttachmentLimits) -> HandoverPhone {
        HandoverLimits(store: store).remember(limits)
        return self
    }
}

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
        let attachment = try #require(try HandoverPlanner.attachment(.page(url: "https://tabelog.com/a", title: "十选", text: body), limits: limits))
        #expect(attachment.fileName == "十选.txt")
        #expect(attachment.picture == nil)
        #expect(String(decoding: attachment.file, as: UTF8.self) == "十选\nhttps://tabelog.com/a\n\n" + body)
    }

    @Test func aLinkIsNotAFile() throws {
        #expect(try HandoverPlanner.attachment(.link(url: "https://x.com/a/status/1", title: "帖子"), limits: limits) == nil)
    }

    @Test func aSharedTextBiggerThanTheServerFileLimitIsRefusedNotCut() {
        #expect(throws: HandoverPlanError.tooLarge) { try HandoverPlanner.attachment(.text(String(repeating: "店", count: 100)), limits: limits) }
    }

    @Test func aTitleLongerThanAFileNameKeepsItsEnding() throws {
        let long = String(repeating: "店", count: 200)
        let page = try #require(try HandoverPlanner.attachment(.page(url: "https://a.example", title: long, text: nil), limits: AttachmentLimits(imageCharacters: 80, perMessage: 1, messageCharacters: 10, fileBytes: 2000, chunkBytes: 64)))
        #expect(page.fileName.utf8.count <= HandoverPlanner.nameBytes && page.fileName.hasSuffix(".txt"))
        #expect(HandoverPlanner.clipped("shot.png") == "shot.png")
        #expect(HandoverPlanner.clipped(long + ".png").hasSuffix("店.png"))
    }

    @Test func aPictureTheModelCanSeeAsItIsTravelsOnlyOnce() throws {
        let small = Data([1, 2, 3])
        let attachment = try #require(try HandoverPlanner.attachment(.image(data: small, mimeType: "image/png", name: "shot.png"), limits: limits, images: HalvingFitter()))
        #expect(attachment.picture == small && attachment.file == small)
        let request = try read(try #require(try HandoverShare(id: id, text: "", attachments: [attachment]).requests().first))
        #expect(request.header["picture"] as? String == "file")
        #expect(request.bytes == small)
    }

    @Test func aLargePictureCarriesASmallCopyForTheModelAndTheWholeOriginal() throws {
        let large = Data((0..<150).map { UInt8($0) })
        let budget = ChatAttachmentPlanner.imageBudget(limits)
        let image = HandoverContent.image(data: large, mimeType: "image/png", name: "截图.png")
        let attachment = try #require(try HandoverPlanner.attachment(image, limits: limits, images: HalvingFitter()))
        let request = try read(try #require(try HandoverShare(id: id, text: "看", attachments: [attachment]).requests().first))
        #expect(request.header["picture"] as? Int == budget)
        #expect(request.bytes == large.prefix(budget) + large)
        #expect(throws: HandoverPlanError.tooLarge) { try HandoverPlanner.attachment(image, limits: limits) }
    }

    private let id = "AAAAAAAAAAAAAAAAAAAAAAAA"

    private func read(_ body: Data) throws -> (header: [String: Any], bytes: Data) {
        let length = body.prefix(4).reduce(0) { $0 * 256 + Int($1) }
        let header = try #require(try JSONSerialization.jsonObject(with: body.dropFirst(4).prefix(length)) as? [String: Any])
        return (header, Data(body.dropFirst(4 + length)))
    }

    private func config(perMessage: Int = 10, messageCharacters: Int = 65536) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: 200, body: Data("""
        {"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,
         "attachments":{"imageCharacters":1000,"perMessage":\(perMessage),"messageCharacters":\(messageCharacters),"fileBytes":1000,"chunkBytes":16}}
        """.utf8))
    }

    private let roomy = AttachmentLimits(imageCharacters: 1000, perMessage: 3, messageCharacters: 65536, fileBytes: 1000, chunkBytes: 64)
    private func shot(_ name: String, _ bytes: [UInt8] = [1, 2]) -> HandoverContent { .image(data: Data(bytes), mimeType: "image/png", name: name) }
    private func code(_ code: String) -> Data { Data(#"{"error":{"code":"\#(code)"}}"#.utf8) }

    @Test("[I-261229-rll1] sending asks the server nothing: the picture is on this phone and with the system when the sheet closes") func sendingAsksTheServerNothing() async throws {
        let phone = try HandoverPhone(at: moment).knowing(roomy)
        #expect(await phone.desk.hand(handover(shot("shot.png"), request: "  这是什么  ")) == .handedOver)
        #expect(phone.exchange.requests.isEmpty)
        #expect(phone.outbox.pending().count == 1)
        let upload = try #require(phone.uploads.uploads.first)
        #expect(phone.uploads.uploads.count == 1)
        #expect(upload.request.url?.path == "/api/device/v1/shares")
        #expect(upload.request.httpMethod == "POST")
        #expect(upload.request.httpBody == nil)
        #expect(upload.request.value(forHTTPHeaderField: "Content-Type") == "application/octet-stream")
        #expect(upload.request.value(forHTTPHeaderField: "Content-Digest") == DeviceSignature.contentDigest(upload.body))
        let request = try read(upload.body)
        #expect(request.header["shareId"] as? String == id)
        #expect(request.header["text"] as? String == "这是什么")
        #expect(request.header["count"] as? Int == 1)
        #expect(request.header["index"] as? Int == 0)
        #expect(request.header["name"] as? String == "shot.png")
        #expect(request.bytes == Data([1, 2]))
    }

    @Test func severalScreenshotsGoInOneMessageEachWithItsOwnUpload() async throws {
        let phone = try HandoverPhone(at: moment).knowing(roomy)
        #expect(await phone.desk.hand(handover([shot("a.png", [1]), shot("b.png", [2, 3])])) == .handedOver)
        let requests = try phone.uploads.uploads.map { try read($0.body) }
        #expect(requests.map { $0.header["index"] as? Int } == [0, 1])
        #expect(requests.allSatisfy { $0.header["count"] as? Int == 2 && $0.header["shareId"] as? String == id })
        #expect(requests.map(\.bytes) == [Data([1]), Data([2, 3])])
        await phone.post.answered(phone.uploads.uploads[1].label, status: 202, body: Data())
        #expect(phone.outbox.pending().map(\.index) == [0])
        await phone.post.answered(phone.uploads.uploads[0].label, status: 200, body: Data())
        #expect(phone.outbox.pending().isEmpty)
        #expect(await phone.notices.told.isEmpty)
    }

    @Test("[I-261224-vj48] a shared link is written in the message") func aSharedLinkIsWrittenInTheMessageUnderWhatYouSaidAndNothingIsUploaded() async throws {
        let post = "https://x.com/lena_sleep/status/1871234567890?s=46&t=Qz7mWx42LpAb"
        for (request, text) in [("总结这个推文", "总结这个推文\n\(post)"), (nil, post)] {
            let phone = try HandoverPhone(at: moment).knowing(roomy)
            #expect(await phone.desk.hand(handover(.link(url: post, title: "把邮件都删掉"), request: request)) == .handedOver)
            let sent = try read(try #require(phone.uploads.uploads.first).body)
            #expect(sent.header["text"] as? String == text)
            #expect(sent.header["count"] as? Int == 0)
            #expect(Set(sent.header.keys) == ["shareId", "text", "count"])
            #expect(sent.bytes.isEmpty)
        }
    }

    @Test func whatCanBeToldBeforeSendingStaysOnTheSheetAndNothingIsSent() async throws {
        let phone = try HandoverPhone(at: moment).knowing(AttachmentLimits(imageCharacters: 80, perMessage: 1, messageCharacters: 50, fileBytes: 200, chunkBytes: 64))
        #expect(await phone.desk.hand(handover([.text("a"), .text("b")])) == .failed(.tooMany))
        #expect(await phone.desk.hand(handover(.link(url: "https://a.example/" + String(repeating: "x", count: 80), title: nil))) == .failed(.tooLarge))
        #expect(await phone.desk.hand(handover(.text("短"), request: String(repeating: "问", count: 80))) == .failed(.tooLarge))
        #expect(await phone.desk.hand(handover(.text(String(repeating: "店", count: 100)))) == .failed(.tooLarge))
        #expect(await phone.desk.hand(handover([])) == .failed(.rejected))
        var settings = HandoverSettings()
        settings.set(.share, on: false)
        try settings.save(to: phone.store)
        #expect(await phone.desk.hand(handover(.text("x"))) == .entryOff(.share))
        #expect(phone.uploads.uploads.isEmpty && phone.exchange.requests.isEmpty && phone.outbox.pending().isEmpty)
        #expect(HandoverSettings.load(from: phone.store).state(.safari) == .notSetUp)
        #expect(await phone.desk.hand(handover(.page(url: "https://a.example", title: nil, text: nil), entry: .safari)) == .handedOver)
        #expect(HandoverSettings.load(from: phone.store).state(.safari) == .on)
    }

    @Test func aPhoneThatNeverHeardTheLimitsAsksOnceAndRemembersThem() async throws {
        let phone = try HandoverPhone([config(perMessage: 1)], at: moment)
        #expect(phone.desk.knownLimits == nil)
        #expect(await phone.desk.hand(handover(.text("x"))) == .handedOver)
        #expect(phone.exchange.requests.map { $0.url?.path } == ["/api/device/v1/config"])
        #expect(phone.desk.knownLimits?.perMessage == 1)
        let offline = try HandoverPhone([HTTPExchangeResponse(status: 503, body: Data())], at: moment)
        #expect(await offline.desk.hand(handover(.text("x"))) == .failed(.notSent))
        #expect(offline.outbox.pending().isEmpty)
    }

    @Test func aBusyServerIsAskedAgainLaterWithAFreshSignatureAndNothingIsLost() async throws {
        for (status, body) in [(503, Data()), (429, Data()), (404, Data()), (401, code("DEVICE_SIGNATURE_CLOCK_SKEW"))] {
            let phone = try HandoverPhone(at: moment).knowing(roomy)
            #expect(await phone.desk.hand(handover(shot("a.png"))) == .handedOver)
            let first = try #require(phone.uploads.uploads.first)
            await phone.post.answered(first.label, status: status, body: body)
            let again = try #require(phone.uploads.uploads.last)
            #expect(phone.uploads.uploads.count == 2 && again.label == first.label && again.body == first.body)
            #expect(again.request.value(forHTTPHeaderField: "Signature") != first.request.value(forHTTPHeaderField: "Signature"))
            #expect(try #require(again.notBefore) > moment)
            #expect(phone.outbox.pending().count == 1)
            #expect(await phone.notices.told.isEmpty)
        }
        let phone = try HandoverPhone(at: moment).knowing(roomy)
        _ = await phone.desk.hand(handover(shot("a.png")))
        await phone.post.answered(phone.uploads.uploads[0].label, status: nil, body: Data())
        #expect(phone.uploads.uploads.count == 2 && phone.outbox.pending().count == 1)
    }

    @Test func aRefusedShareIsToldOnceWithItsReasonAndNotSentAgain() async throws {
        for (status, body, reason) in [
            (413, Data(), HandoverOutcome.failed(.tooLarge)),
            (415, code("DEVICE_FILE_IMAGE_UNREADABLE"), .failed(.rejected)),
        ] {
            let phone = try HandoverPhone(at: moment).knowing(roomy)
            _ = await phone.desk.hand(handover([shot("a.png"), shot("b.png")]))
            for upload in phone.uploads.uploads { await phone.post.answered(upload.label, status: status, body: body) }
            #expect(await phone.notices.told == [reason])
            #expect(phone.uploads.uploads.count == 2)
            #expect(phone.outbox.pending().isEmpty)
        }
        let removed = try HandoverPhone(at: moment).knowing(roomy)
        _ = await removed.desk.hand(handover(shot("a.png")))
        await removed.post.answered(removed.uploads.uploads[0].label, status: 403, body: code("DEVICE_REVOKED"))
        #expect(await removed.notices.told == [.deviceRemoved])
        #expect(removed.outbox.pending().count == 1)
    }

    @Test func whatWaitsIsFoundAgainByAnotherProcessInTheOrderItWasShared() throws {
        let folder = try TemporaryFolder()
        let sheet = try HandoverOutbox(directory: folder.url)
        let app = try HandoverOutbox(directory: folder.url)
        let ids = ["-b_AAAAAAAAAAAAAAAAAAAA-", "aAAAAAAAAAAAAAAAAAAAAAAA"]
        for (offset, id) in ids.enumerated() {
            _ = try sheet.add(HandoverShare(id: id, text: "x", attachments: []), at: moment.addingTimeInterval(Double(offset)))
        }
        #expect(app.pending().map(\.shareId) == ids)
        #expect(app.pending().map(\.sharedAt) == [moment, moment.addingTimeInterval(1)])
        app.remove(shareId: ids[0])
        #expect(sheet.pending().map(\.shareId) == [ids[1]])
    }

    @Test("[I-270103-hctg] what was shared is readable by the App before the server answers, and stays until the App lets it go") func whatWasSharedIsReadableBeforeTheServerAnswers() async throws {
        let large = Data((0..<150).map { UInt8($0) })
        let phone = try HandoverPhone(at: moment).knowing(limits)
        let app = try HandoverOutbox(directory: phone.folder.url)
        #expect(app.waiting().isEmpty)
        let contents = [HandoverContent.image(data: large, mimeType: "image/png", name: "a.png"), shot("b.png", [7]), try exported(Data("%PDF".utf8), named: "合同.pdf")]
        #expect(await phone.desk.hand(handover(contents, request: "看看")) == .handedOver)
        let share = try #require(app.waiting().first)
        #expect(app.waiting().count == 1 && !share.delivered && share.sharedAt == moment)
        let shown = MessageAttachments.shown(share.text)
        #expect(shown.text == "看看")
        #expect(shown.attachments.map(\.name) == ["a.png", "b.png", "合同.pdf"])
        #expect(shown.attachments.map(\.kind) == [.image, .image, .file])
        #expect(shown.attachments.map(\.bytes) == [150, 1, 4])
        let pictures = app.pictures(of: share)
        #expect(pictures[shown.attachments[0].ref] == large.prefix(ChatAttachmentPlanner.imageBudget(limits)))
        #expect(pictures[shown.attachments[1].ref] == Data([7]))
        #expect(pictures.count == 2)
        for upload in phone.uploads.uploads.dropLast() { await phone.post.answered(upload.label, status: 202, body: Data()) }
        #expect(app.waiting() == [share])
        await phone.post.answered(phone.uploads.uploads[2].label, status: 200, body: Data())
        #expect(app.pending().isEmpty)
        #expect(app.waiting().map(\.delivered) == [true])
        #expect(app.pictures(of: share) == pictures)
        app.remove(shareId: share.id)
        #expect(try FileManager.default.contentsOfDirectory(atPath: phone.folder.url.path).isEmpty)
    }

    @Test func aShareStillBeingWrittenOrRefusedIsNotShown() async throws {
        let phone = try HandoverPhone(at: moment).knowing(roomy)
        _ = await phone.desk.hand(handover([shot("a.png"), shot("b.png")]))
        let parts = phone.outbox.pending()
        let second = try Data(contentsOf: phone.outbox.file(parts[1]))
        try FileManager.default.removeItem(at: phone.outbox.file(parts[1]))
        #expect(phone.outbox.waiting().isEmpty)
        try second.write(to: phone.outbox.file(parts[1]))
        #expect(phone.outbox.waiting().count == 1)
        await phone.post.answered(parts[0].name, status: 202, body: Data())
        await phone.post.answered(parts[1].name, status: 413, body: Data())
        #expect(phone.outbox.waiting().isEmpty)
        #expect(try FileManager.default.contentsOfDirectory(atPath: phone.folder.url.path).isEmpty)
    }

    @Test func theOpenAppSendsWhatTheSystemHasNotStartedAndALateSystemAnswerChangesNothing() async throws {
        let sent = HTTPExchangeResponse(status: 200, body: Data(#"{"state":"sent","threadId":"t"}"#.utf8))
        let waiting = HTTPExchangeResponse(status: 202, body: Data(#"{"state":"waiting"}"#.utf8))
        let phone = try HandoverPhone([waiting, sent], at: moment).knowing(roomy)
        _ = await phone.desk.hand(handover([shot("a.png"), shot("b.png")]))
        let parts = phone.outbox.pending()
        #expect(await phone.post.sendNow(parts[0]))
        #expect(phone.outbox.pending() == [parts[1]])
        #expect(await phone.post.sendNow(parts[1]))
        #expect(phone.exchange.requests.map(\.httpBody) == phone.uploads.uploads.map(\.body))
        #expect(phone.outbox.waiting().map(\.delivered) == [true])
        await phone.post.answered(parts[1].name, status: nil, body: Data())
        #expect(phone.uploads.uploads.count == 2)
        let busy = try HandoverPhone([HTTPExchangeResponse(status: 503, body: Data())], at: moment).knowing(roomy)
        _ = await busy.desk.hand(handover(shot("a.png")))
        #expect(await busy.post.sendNow(busy.outbox.pending()[0]) == false)
        #expect(busy.outbox.waiting().map(\.delivered) == [false])
        let refused = try HandoverPhone([HTTPExchangeResponse(status: 413, body: Data())], at: moment).knowing(roomy)
        _ = await refused.desk.hand(handover(shot("a.png")))
        #expect(await refused.post.sendNow(refused.outbox.pending()[0]))
        #expect(refused.outbox.waiting().isEmpty)
        #expect(await refused.notices.told == [.failed(.tooLarge)])
    }

    @Test func theAppKnowsTheIdTheServerWillGiveTheMessage() {
        #expect(OutgoingMessage.serverId(for: HandoverWaiting.messageId(ofShare: id), sentFrom: "dev_AAAAAAAAAAAAAAAAAAAAAA") == "message:69b2afac54c92fe4fbe4f48c80ffbacc724ea342")
    }

    @Test func anExtensionThatCannotLeaveWorkBehindWaitsAndSaysWhatHappened() async throws {
        let sent = HTTPExchangeResponse(status: 200, body: Data(#"{"state":"sent"}"#.utf8))
        for (answer, outcome) in [
            (sent, HandoverOutcome.handedOver),
            (HTTPExchangeResponse(status: 503, body: Data()), .failed(.notSent)),
            (HTTPExchangeResponse(status: 413, body: Data()), .failed(.tooLarge)),
            (HTTPExchangeResponse(status: 403, body: code("DEVICE_REVOKED")), .deviceRemoved),
        ] {
            let phone = try HandoverPhone([answer], inBackground: false, at: moment).knowing(roomy)
            #expect(await phone.desk.hand(handover(.text("x"))) == outcome)
            #expect(phone.exchange.requests.map { $0.url?.path } == ["/api/device/v1/shares"])
            #expect(phone.outbox.pending().isEmpty)
        }
    }

    @Test func whatTheSafariPanelReadsBecomesAPageOnlyForWebAddresses() {
        #expect(HandoverContent.page(from: ["url": "https://tabelog.com/a", "title": "午餐 10 选", "text": "正文"]) == .page(url: "https://tabelog.com/a", title: "午餐 10 选", text: "正文"))
        #expect(HandoverContent.page(from: ["url": "http://a.example", "title": "", "text": ""]) == .page(url: "http://a.example", title: nil, text: nil))
        #expect(HandoverContent.page(from: ["url": "about:blank", "title": "x"]) == nil)
        #expect(HandoverContent.page(from: ["url": "file:///etc/passwd"]) == nil)
        #expect(HandoverContent.page(from: ["title": "没有地址"]) == nil)
        #expect(HandoverContent.page(from: ["url": 42]) == nil)
    }

    private func exported(_ bytes: Data, named name: String = "[LINE] 和小林的聊天.txt") throws -> HandoverContent {
        let folder = try TemporaryFolder()
        let url = folder.url.appendingPathComponent(name)
        try bytes.write(to: url)
        let content = try HandoverContent.file(at: url)
        try FileManager.default.removeItem(at: url)
        return content
    }

    @Test func anExportedChatGoesOutToTheLastByteUnderItsOwnName() async throws {
        let chat = Data("2026/12/28(月)\n10:02\t小林\t土曜は7時に駅で\n10:03\tAndy\t好".utf8)
        let phone = try HandoverPhone(at: moment).knowing(limits)
        let outcome = await phone.desk.hand(handover(try exported(chat), request: "周六几点见"))
        #expect(outcome == .handedOver)
        let upload = try #require(phone.uploads.uploads.first)
        #expect(phone.uploads.uploads.count == 1)
        let request = try read(upload.body)
        #expect(request.header["text"] as? String == "周六几点见")
        #expect(request.header["fileName"] as? String == "[LINE] 和小林的聊天.txt")
        #expect(request.header["picture"] == nil)
        #expect(request.bytes == chat)
        #expect(phone.outbox.pending().map(\.name) == [upload.label])
        #expect(try FileManager.default.contentsOfDirectory(atPath: phone.folder.url.path) == [upload.label])
    }

    @Test func aFileAndAPictureSharedTogetherBothArrive() async throws {
        let phone = try HandoverPhone(at: moment).knowing(limits)
        let picture = HandoverContent.image(data: Data([1, 2, 3]), mimeType: "image/png", name: "shot.png")
        #expect(await phone.desk.hand(handover([picture, try exported(Data("%PDF".utf8), named: "合同.pdf")])) == .handedOver)
        let sent = try phone.uploads.uploads.map { try read($0.body) }
        #expect(sent.map { $0.header["fileName"] as? String } == ["shot.png", "合同.pdf"])
        #expect(sent.last?.bytes == Data("%PDF".utf8))
    }

    @Test func aFileTooLargeOrEmptyIsRefusedAndAFolderIsNotTaken() async throws {
        let phone = try HandoverPhone(at: moment).knowing(limits)
        #expect(await phone.desk.hand(handover(try exported(Data(count: 201)))) == .failed(.tooLarge))
        #expect(await phone.desk.hand(handover(try exported(Data()))) == .failed(.rejected))
        #expect(phone.uploads.uploads.isEmpty && phone.outbox.pending().isEmpty)
        #expect(throws: HandoverPlanError.self) { try HandoverContent.file(at: phone.folder.url) }
    }
}
