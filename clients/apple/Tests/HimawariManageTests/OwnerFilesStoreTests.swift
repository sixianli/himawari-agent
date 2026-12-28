import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HimawariCore
import XCTest
@testable import HimawariManage

private actor FileCabinet: DeviceTransport {
    private var refuses = false

    func refuse(_ on: Bool) { refuses = on }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-11-12T00:00:30.000Z"}"#.utf8))
        }
        if await refuses { return DeviceResponse(status: 503, body: Data(#"{"error":{"code":"BUSY"}}"#.utf8)) }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        guard case let .object(query)? = body["payload"] else { return DeviceResponse(status: 400, body: Data()) }
        let name = switch (query["search"], query["section"]) {
        case let (.string(words)?, .null?): "\(words).pdf"
        case (_, .string("photos")?): "beach.jpg"
        case (_, .string("finished")?): "brief.html"
        default: "notes.txt"
        }
        return DeviceResponse(status: 200, body: Data(#"{"payload":{"files":[{"fileId":"file:\#(name)","name":"\#(name)","kind":"document","mediaType":"text/plain","sizeBytes":1,"origin":"uploaded","createdAt":"2026-12-22T00:00:00.000Z","version":1,"threadId":"t1","threadTitle":null,"deleted":false,"contentPath":null}],"nextCursor":null,"generatedAt":"2026-12-22T00:00:00.000Z"}}"#.utf8))
    }
}

private struct NoNetwork: HTTPExchange {
    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse { throw URLError(.notConnectedToInternet) }
    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) { throw HTTPExchangeError.streamingUnsupported }
}

@MainActor
final class OwnerFilesStoreTests: XCTestCase {
    private func store(_ cabinet: FileCabinet) -> OwnerFilesStore {
        OwnerFilesStore(gateway: ManageGateway(transport: cabinet, makeIdentifier: { "0123456789abcdef0123" }), api: DeviceAPI(http: DeviceHTTPClient(exchange: NoNetwork())))
    }

    func testAFailedSearchNeverShowsTheOldListAsItsResult() async {
        let cabinet = FileCabinet()
        let store = store(cabinet)
        await store.load()
        XCTAssertEqual(store.files.map(\.name), ["notes.txt"])
        await cabinet.refuse(true)
        store.search = "合同"
        await store.load()
        XCTAssertEqual(store.files, [])
        XCTAssertEqual(store.phase, .failed)
        await cabinet.refuse(false)
        await store.load()
        XCTAssertEqual(store.files.map(\.name), ["合同.pdf"])
        XCTAssertEqual(store.phase, .loaded)
    }

    func testAFailedRefreshOfTheSameListKeepsItOnScreen() async {
        let cabinet = FileCabinet()
        let store = store(cabinet)
        await store.load()
        await cabinet.refuse(true)
        await store.load()
        XCTAssertEqual(store.files.map(\.name), ["notes.txt"])
        XCTAssertEqual(store.phase, .loaded)
    }

    func testAFirstReadThatFailsSaysSo() async {
        let cabinet = FileCabinet()
        await cabinet.refuse(true)
        let store = store(cabinet)
        await store.load()
        XCTAssertEqual(store.phase, .failed)
    }

    func testEachSectionShowsItsOwnFilesAndKeepsThemWhenTheOwnerComesBack() async {
        let cabinet = FileCabinet()
        let store = store(cabinet)
        await store.load()
        store.section = .photos
        XCTAssertEqual(store.files, [], "photos show the files of another section before they are read")
        XCTAssertEqual(store.phase, .loading)
        await store.load()
        XCTAssertEqual(store.files.map(\.name), ["beach.jpg"])
        await cabinet.refuse(true)
        store.section = .files
        XCTAssertEqual(store.files.map(\.name), ["notes.txt"])
        XCTAssertEqual(store.phase, .loaded)
        store.section = .working
        await store.load()
        XCTAssertEqual(store.phase, .failed)
    }

    func testTheLatestFilesAreFinishedOnesThatOpenAndDoNotTouchTheOpenList() async {
        let store = store(FileCabinet())
        await store.loadLatest()
        XCTAssertEqual(store.latest, [], "a file that cannot be opened is offered as a preview")
        XCTAssertEqual(store.latestPhase, .loaded)
        XCTAssertEqual(store.phase, .loading)
        let demo = OwnerFilesStore(files: ManageDemo.latestFiles())
        await demo.loadLatest()
        XCTAssertEqual(demo.latest.map(\.shownName), ["豌豆射手", "窗边的花", "去北海带的东西"])
    }

    func testPhotosFillRowsOfThreeWithoutLosingAny() {
        let photos = ManageDemo.latestFiles().filter { $0.section == .photos }
        let rows = PhotoRow.rows(of: photos)
        XCTAssertEqual(rows.map(\.photos.count), [3, 2])
        XCTAssertEqual(rows.flatMap(\.photos), photos)
        XCTAssertEqual(PhotoRow.rows(of: []), [])
    }
}
