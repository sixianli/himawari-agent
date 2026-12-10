import Foundation
@testable import HimawariCore
import Testing

@Suite struct ChatAttachmentTests {
    private func config(image: Int = 1000, perMessage: Int = 3, message: Int = 65536, attachments: Bool = true) -> String {
        let limits = attachments ? #","attachments":{"textCharacters":10,"imageCharacters":\#(image),"perMessage":\#(perMessage),"messageCharacters":\#(message)}"# : ""
        return #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2\#(limits)}"#
    }

    private func ok(_ text: String, status: Int = 200) -> HTTPExchangeResponse {
        HTTPExchangeResponse(status: status, body: Data(text.utf8))
    }

    private func api(_ exchange: RecordingExchange) throws -> DeviceAPI {
        let http = DeviceHTTPClient(exchange: exchange, now: { Date(timeIntervalSince1970: 1_800_000_000) })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", access: nil, deviceKey: try SoftwareKeySigner()))
        return DeviceAPI(http: http)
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
            ChatAttachment(id: "F1", name: "合同.pdf", content: .text("正文", kind: .pdf), originalBytes: 677_000),
            ChatAttachment(name: "我现在的位置", content: .place(place)),
        ]
        let early = MessageAttachments.provisional(text: "这是哪", attachments: chosen)
        #expect(early.images == ["local:P1": Data([1, 2, 3])])
        let exchange = RecordingExchange([
            ok(config()),
            ok(#"{"ref":"payload:img"}"#, status: 201),
            ok(#"{"ref":"payload:pdf"}"#, status: 201),
        ])
        let sent = try await api(exchange).compose(text: "这是哪", attachments: chosen, requestId: "REQ", images: nil)
        let before = MessageAttachments.shown(early.text)
        let after = MessageAttachments.shown(sent)
        #expect(before.text == after.text)
        #expect(before.attachments.map(\.name) == after.attachments.map(\.name))
        #expect(before.attachments.map(\.kind) == after.attachments.map(\.kind))
        #expect(before.attachments.map(\.ref) == ["local:P1", "local:F1"])
        #expect(MessageAttachments.places(early.text) == MessageAttachments.places(sent))
    }

    @Test func aPhotoIsUploadedButALocationGoesInTheMessageAsAPlaceNotAFile() async throws {
        let exchange = RecordingExchange([
            ok(config()),
            ok(#"{"ref":"payload:img"}"#, status: 201),
        ])
        let place = SharedPlace(latitude: 34.70251, longitude: 135.49594, accuracy: 12.4, address: "大阪市北区梅田一丁目")
        let composed = try await api(exchange).compose(
            text: "这是哪",
            attachments: [
                ChatAttachment(name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/png")),
                ChatAttachment(name: "我现在的位置", content: .place(place)),
            ],
            requestId: "REQ",
            images: nil
        )
        #expect(composed == "这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>\n\n<place lat=\"34.70251\" lon=\"135.49594\" accuracy=\"12\" address=\"大阪市北区梅田一丁目\"/>")
        #expect(exchange.requests.count == 2)
        let first = try JSONSerialization.jsonObject(with: try #require(exchange.requests[1].httpBody)) as? [String: Any]
        #expect(first?["as"] as? String == "image")
        #expect(first?["requestId"] as? String == "REQ-0")
        let shown = MessageAttachments.shown(composed)
        #expect(shown.text == "这是哪")
        #expect(shown.attachments.map(\.name) == ["照片"])
        #expect(MessageAttachments.places(composed) == [SharedPlace(latitude: 34.70251, longitude: 135.49594, accuracy: 12, address: "大阪市北区梅田一丁目")])
    }

    @Test func aLocationAloneNeedsNoServerCallAndReadsBackAsItsAddress() async throws {
        let exchange = RecordingExchange([])
        let place = SharedPlace(latitude: 35.75, longitude: 139.73, accuracy: -1, address: "北区\"豊島\"<8-4-1>\n東京都")
        let composed = try await api(exchange).compose(text: "", attachments: [ChatAttachment(name: "位置", content: .place(place))], requestId: "R", images: nil)
        #expect(exchange.requests.isEmpty)
        #expect(composed == "<place lat=\"35.75000\" lon=\"139.73000\" address=\"北区豊島8-4-1 東京都\"/>")
        #expect(MessageAttachments.shown(composed).text.isEmpty)
        #expect(MessageAttachments.preview(composed) == "北区豊島8-4-1 東京都")
        #expect(MessageAttachments.places("<place lat=\"91\" lon=\"0\"/>").isEmpty)
        #expect(MessageAttachments.shown("看 <place lat=\"1\" lon=\"2\"/> 这里").text == "看 <place lat=\"1\" lon=\"2\"/> 这里")
    }

    @Test func aBigPhotoIsShrunkToTheServerBudgetOrRefused() async throws {
        let big = ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/heic"))
        let shrunk = RecordingExchange([ok(config(image: 40)), ok(#"{"ref":"payload:img"}"#, status: 201)])
        let composed = try await api(shrunk).compose(text: "", attachments: [big], requestId: "R", images: Shrinker())
        #expect(composed.hasPrefix("<file name=\"照片\" ref=\"payload:img\""))
        let body = try JSONSerialization.jsonObject(with: try #require(shrunk.requests[1].httpBody)) as? [String: Any]
        #expect((body?["content"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true)
        let refused = RecordingExchange([ok(config(image: 40))])
        await #expect(throws: ChatAttachmentProblem.tooLarge) {
            try await api(refused).compose(text: "", attachments: [big], requestId: "R", images: nil)
        }
        #expect(refused.requests.count == 1)
    }

    @Test func tooManyOrAnOldServerStopBeforeAnythingIsUploaded() async throws {
        let piece = ChatAttachment(name: "a", content: .text("x", kind: .text))
        let many = RecordingExchange([ok(config(perMessage: 1))])
        await #expect(throws: ChatAttachmentProblem.tooMany(limit: 1)) {
            try await api(many).compose(text: "", attachments: [piece, piece], requestId: "R", images: nil)
        }
        #expect(many.requests.count == 1)
        let old = RecordingExchange([ok(config(attachments: false))])
        await #expect(throws: ChatAttachmentProblem.serverOutdated) {
            try await api(old).compose(text: "", attachments: [piece], requestId: "R", images: nil)
        }
    }

    @Test func aServerThatCannotReadImagesIsNotSentOne() async throws {
        let photo = ChatAttachment(name: "照片", content: .image(data: Data([1, 2, 3]), mimeType: "image/jpeg"))
        let blind = RecordingExchange([ok(config(image: 0))])
        await #expect(throws: ChatAttachmentProblem.imagesUnsupported) {
            try await api(blind).compose(text: "看看", attachments: [photo], requestId: "R", images: nil)
        }
        #expect(blind.requests.count == 1)
        let refusing = RecordingExchange([ok(config()), ok(#"{"error":{"code":"ATTACHMENT_IMAGE_UNSUPPORTED"}}"#, status: 415)])
        await #expect(throws: ChatAttachmentProblem.imagesUnsupported) {
            try await api(refusing).compose(text: "看看", attachments: [photo], requestId: "R", images: nil)
        }
        let text = ChatAttachment(name: "笔记", content: .text("你好", kind: .text))
        let textOnly = RecordingExchange([ok(config(image: 0)), ok(#"{"ref":"payload:t"}"#, status: 201)])
        let composed = try await api(textOnly).compose(text: "", attachments: [text], requestId: "R", images: nil)
        #expect(composed.hasPrefix("<file name=\"笔记\" ref=\"payload:t\""))
    }

    @Test func theTagCarriesTheSizeOfTheOriginalTextNotTheClippedOne() async throws {
        let exchange = RecordingExchange([ok(config()), ok(#"{"ref":"payload:t"}"#, status: 201)])
        let composed = try await api(exchange).compose(
            text: "",
            attachments: [ChatAttachment(name: "笔记", content: .text("0123456789abcdef", kind: .text))],
            requestId: "R",
            images: nil
        )
        #expect(composed == "<file name=\"笔记\" ref=\"payload:t\" bytes=\"16\" kind=\"text\" truncated=\"1\"/>")
    }

    @Test func theTagCarriesTheSizeOfTheOriginalFileNotTheReencodedOrShrunkOne() async throws {
        let exchange = RecordingExchange([ok(config(image: 40)), ok(#"{"ref":"payload:img"}"#, status: 201), ok(#"{"ref":"payload:pdf"}"#, status: 201)])
        let composed = try await api(exchange).compose(
            text: "",
            attachments: [
                ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/jpeg"), originalBytes: 4_800_000),
                ChatAttachment(name: "合同.pdf", content: .text("第一页", kind: .pdf), originalBytes: 912_000),
            ],
            requestId: "R",
            images: Shrinker()
        )
        #expect(composed == "<file name=\"照片\" ref=\"payload:img\" bytes=\"4800000\" kind=\"image\"/>\n\n<file name=\"合同.pdf\" ref=\"payload:pdf\" bytes=\"912000\" kind=\"pdf\"/>")
    }

    @Test func aPhotoWithoutAKnownOriginalSizeReportsTheBytesItWasPickedWith() async throws {
        let exchange = RecordingExchange([ok(config(image: 40)), ok(#"{"ref":"payload:img"}"#, status: 201)])
        let composed = try await api(exchange).compose(
            text: "",
            attachments: [ChatAttachment(name: "照片", content: .image(data: Data(repeating: 1, count: 200), mimeType: "image/jpeg"))],
            requestId: "R",
            images: Shrinker()
        )
        #expect(composed == "<file name=\"照片\" ref=\"payload:img\" bytes=\"200\" kind=\"image\"/>")
    }

    @Test func aServerWhoseConfigHasNoAttachmentLimitsDoesNotOfferThePlusButton() throws {
        let decoder = JSONDecoder()
        #expect(try decoder.decode(DeviceConfiguration.self, from: Data(config(attachments: false).utf8)).acceptsChatAttachments == false)
        #expect(try decoder.decode(DeviceConfiguration.self, from: Data(config().utf8)).acceptsChatAttachments == true)
    }

    @Test func filesOverTheSizeCapOrOfUnknownSizeAreNotRead() {
        #expect(ChatAttachmentPlanner.fileFits(bytes: 1024))
        #expect(ChatAttachmentPlanner.fileFits(bytes: ChatAttachmentPlanner.maxFileBytes))
        #expect(!ChatAttachmentPlanner.fileFits(bytes: ChatAttachmentPlanner.maxFileBytes + 1))
        #expect(!ChatAttachmentPlanner.fileFits(bytes: 4 * 1024 * 1024 * 1024))
        #expect(!ChatAttachmentPlanner.fileFits(bytes: nil))
    }

    @Test func theChatListPreviewHidesTheTags() {
        #expect(MessageAttachments.preview("<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>") == "照片")
        #expect(MessageAttachments.preview("这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"3\" kind=\"image\"/>") == "这是哪")
        #expect(MessageAttachments.preview("写 <file 标签 /> 的教程") == "写 <file 标签 /> 的教程")
    }

    @Test func withoutAttachmentsNothingIsAskedOfTheServer() async throws {
        let exchange = RecordingExchange([])
        #expect(try await api(exchange).compose(text: "你好", attachments: [], requestId: "R", images: nil) == "你好")
        #expect(exchange.requests.isEmpty)
    }

    @Test func theBubbleShowsTheTextAndTheAttachmentNamesButNotTheTags() {
        let text = "这是哪\n\n<file name=\"照片\" ref=\"payload:img\" bytes=\"26\" kind=\"image\"/>\n\n<file name=\"我现在的位置\" ref=\"payload:loc\" bytes=\"30\" kind=\"text\" truncated=\"1\"/>"
        let shown = MessageAttachments.shown(text)
        #expect(shown.text == "这是哪")
        #expect(shown.attachments == [ShownAttachment(name: "照片", kind: .image, ref: "payload:img"), ShownAttachment(name: "我现在的位置", kind: .text, ref: "payload:loc")])
        #expect(MessageAttachments.shown("写 <file 标签 /> 的教程").attachments.isEmpty)
        #expect(MessageAttachments.shown("写 <file 标签 /> 的教程").text == "写 <file 标签 /> 的教程")
    }
}
