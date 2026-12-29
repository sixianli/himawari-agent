import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

private actor TransferServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var uploads: [String] = []
    private var statusReplies: [String]
    private let preview: String
    private let overview: String

    init(statusReplies: [String] = [], preview: String = "{}", overview: String = "{}") {
        self.statusReplies = statusReplies
        self.preview = preview
        self.overview = overview
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-11-26T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        if path == ManageGateway.textPath {
            if case .string(let content)? = body["content"] { await upload(content) }
            let count = await uploads.count
            return DeviceResponse(status: 200, body: Data(#"{"payloadRef":"upload-\#(count)"}"#.utf8))
        }
        await record(body)
        switch body["type"] {
        case .string("data.export.start"):
            return DeviceResponse(status: 200, body: Data(#"{"resultRef":"data-export:abcdefghijklmnopqrstuv","replayed":false}"#.utf8))
        case .string("data.export.status.read"):
            return DeviceResponse(status: 200, body: Data(await nextStatus().utf8))
        case .string("memory.import.preview.read"):
            return DeviceResponse(status: 200, body: Data(preview.utf8))
        case .string("memory.overview.read"):
            return DeviceResponse(status: 200, body: Data(overview.utf8))
        default:
            return DeviceResponse(status: 200, body: Data(#"{"resultRef":"ok","replayed":false}"#.utf8))
        }
    }

    private func record(_ body: [String: JSONValue]) { sent.append(body) }
    private func upload(_ content: String) { uploads.append(content) }
    private func nextStatus() -> String { statusReplies.isEmpty ? "{}" : statusReplies.removeFirst() }
}

private func status(_ state: String, exportId: String = #""data-export:abcdefghijklmnopqrstuv""#, result: String = "null", progress: String = "null", failure: String = "null") -> String {
    #"{"payload":{"exportId":\#(exportId),"state":"\#(state)","startedAt":null,"finishedAt":null,"failureCode":\#(failure),"progress":\#(progress),"result":\#(result),"generatedAt":"2026-11-26T00:00:00.000Z"}}"#
}

private let archive = Data("zip-bytes".utf8)
private let archiveSha = "4b9a4ac59f3c3aa32273260df6cf4bf358d1c46f8415126aa35b6380d0abb8f7"

private func ready(size: Int = 9, sha: String = archiveSha) -> String {
    status("ready", result: #"{"fileName":"himawari-export-2026-12-22.zip","sizeBytes":\#(size),"sha256":"\#(sha)","messages":1,"files":2,"actions":3,"memories":12,"rules":3,"withheld":1,"leftOut":0,"expiresAt":"2026-12-23T00:10:00.000Z"}"#)
}

private actor PartServer {
    private(set) var offsets: [Int] = []
    private var failuresAt: Set<Int>

    init(failuresAt: Set<Int> = []) {
        self.failuresAt = failuresAt
    }

    func read(_ exportId: String, _ offset: Int, _ length: Int) throws -> Data {
        XCTAssertEqual(exportId, "data-export:abcdefghijklmnopqrstuv")
        offsets.append(offset)
        if failuresAt.remove(offset) != nil { throw URLError(.networkConnectionLost) }
        return archive.subdata(in: offset..<(offset + length))
    }
}

private actor ScriptedStatusServer: DeviceTransport {
    private var replies: [Result<DeviceResponse, URLError>]

    init(_ replies: [Result<DeviceResponse, URLError>]) {
        self.replies = replies
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        try await next().get()
    }

    private func next() -> Result<DeviceResponse, URLError> {
        replies.isEmpty ? .failure(URLError(.cannotConnectToHost)) : replies.removeFirst()
    }
}

private func statusReply(_ status: String) -> Result<DeviceResponse, URLError> {
    .success(DeviceResponse(status: 200, body: Data(#"{"payload":{"live":true,"ready":true,"status":"\#(status)","dependencies":[],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-29T08:00:00.000Z"}}"#.utf8)))
}

private actor WaitLog {
    private(set) var seconds: [Int] = []

    func record(_ value: Int) -> Int {
        seconds.append(value)
        return seconds.count
    }
}

private func freshDefaults(_ name: String) -> UserDefaults {
    let defaults = UserDefaults(suiteName: name)!
    defaults.removePersistentDomain(forName: name)
    return defaults
}

@MainActor
final class DataTransferTests: XCTestCase {
    private var scratch: URL!

    override func setUp() async throws {
        scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: scratch)
    }

    private func exportStore(_ server: any DeviceTransport, parts: PartServer = PartServer()) -> DataExportStore {
        DataExportStore(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            downloader: DataExportDownloader(directory: scratch, partBytes: 4) { try await parts.read($0, $1, $2) },
            wait: {}
        )
    }

    private func types(_ server: TransferServer) async -> [String] {
        await server.sent.compactMap { body in
            if case .string(let type)? = body["type"] { return type }
            return nil
        }
    }

    func testExportStartsWithFaceIdFollowsThePackingAndSavesTheCheckedFileInParts() async throws {
        let server = TransferServer(statusReplies: [
            status("none", exportId: "null"),
            status("running", progress: #"{"stage":"files","textsRead":3,"textsTotal":10}"#),
            ready(),
        ])
        let parts = PartServer()
        let store = exportStore(server, parts: parts)
        await store.follow()
        XCTAssertEqual(store.phase, .idle)
        await store.start(reason: "导出")
        XCTAssertEqual(store.phase, .running(nil))
        XCTAssertEqual(store.round, 1)
        await store.follow()
        guard case .ready(let export) = store.phase else { return XCTFail("\(store.phase)") }
        XCTAssertEqual(export.archive.sizeBytes, 9)
        XCTAssertNotNil(export.expiresAt)
        let before = await parts.offsets
        XCTAssertEqual(before, [], "nothing is downloaded before the owner asks to save")

        await store.save()
        guard case .downloaded(let file) = store.saving else { return XCTFail("\(store.saving)") }
        XCTAssertEqual(file.lastPathComponent, "himawari-export-2026-12-22.zip")
        XCTAssertEqual(try Data(contentsOf: file), archive)
        let offsets = await parts.offsets
        XCTAssertEqual(offsets, [0, 4, 8])
        let sent = await types(server)
        XCTAssertEqual(sent, ["data.export.status.read", "data.export.start", "data.export.status.read", "data.export.status.read"])
    }

    func testAnInterruptedDownloadContinuesFromWhereItStopped() async throws {
        let parts = PartServer(failuresAt: [8])
        let store = exportStore(TransferServer(statusReplies: [ready()]), parts: parts)
        await store.follow()
        await store.save()
        XCTAssertEqual(store.saving, .interrupted)
        await store.save()
        guard case .downloaded(let file) = store.saving else { return XCTFail("\(store.saving)") }
        XCTAssertEqual(try Data(contentsOf: file), archive)
        let offsets = await parts.offsets
        XCTAssertEqual(offsets, [0, 4, 8, 8])
    }

    func testExportRefusesAFileThatDoesNotMatchTheServersChecksumAndStartsItOver() async {
        let parts = PartServer()
        let store = exportStore(TransferServer(statusReplies: [ready(sha: String(repeating: "0", count: 64))]), parts: parts)
        await store.follow()
        await store.save()
        XCTAssertEqual(store.saving, .damaged)
        await store.save()
        let offsets = await parts.offsets
        XCTAssertEqual(offsets, [0, 4, 8, 0, 4, 8])
    }

    func testExportShowsTheServersFailureAndAnUnreachableServerIsNotShownAsNoExport() async {
        let failed = exportStore(TransferServer(statusReplies: [status("failed", failure: #""DATA_EXPORT_DISK_FULL""#)]))
        await failed.follow()
        XCTAssertEqual(failed.phase, .failed("DATA_EXPORT_DISK_FULL"))
        XCTAssertNotEqual(M.exportFailed("DATA_EXPORT_DISK_FULL"), M.exportFailed(nil))

        let offline = exportStore(ScriptedStatusServer([]))
        await offline.follow()
        XCTAssertEqual(offline.phase, .unreachable)
        await offline.start(reason: "导出")
        XCTAssertEqual(offline.problem, .start)
    }

    func testLosingTheConnectionWhilePackingKeepsFollowing() async {
        let store = exportStore(ScriptedStatusServer([
            .success(DeviceResponse(status: 200, body: Data(status("running").utf8))),
            .failure(URLError(.networkConnectionLost)),
            .success(DeviceResponse(status: 200, body: Data(ready().utf8))),
        ]))
        await store.follow()
        guard case .ready = store.phase else { return XCTFail("\(store.phase)") }
    }

    func testDeletingFromTheServerAlsoDropsTheDownloadedCopy() async {
        let server = TransferServer(statusReplies: [ready()])
        let store = exportStore(server)
        await store.follow()
        await store.save()
        XCTAssertTrue(FileManager.default.fileExists(atPath: scratch.path))
        await store.removeFromServer()
        XCTAssertEqual(store.phase, .idle)
        XCTAssertFalse(FileManager.default.fileExists(atPath: scratch.path))
        let sent = await types(server)
        XCTAssertEqual(sent.last, "data.export.cancel")
    }

    private static let preview = #"{"payload":{"files":[{"name":"MEMORY.md","state":"read","found":3}],"found":3,"items":[{"contentRef":"memory-import:private:a","text":"每天早上跑步","from":"MEMORY.md","category":"preference","subCategory":null,"flag":null,"selectable":true,"checked":true},{"contentRef":"memory-import:private:b","text":"住在东京","from":"MEMORY.md","category":"identity","subCategory":null,"flag":"duplicate","selectable":false,"checked":false},{"contentRef":"memory-import:sensitive:c","text":"在吃降压药","from":"MEMORY.md","category":"health","subCategory":null,"flag":"unchecked","selectable":true,"checked":false}]}}"#

    func testImportUploadsEachFileAsksForAPreviewAndImportsOnlyTheTickedEntries() async {
        let server = TransferServer(preview: Self.preview)
        let store = MemoryImportStore(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            makeBatchId: { "memory-import-test" }
        )
        await store.preview(.codex, files: [MemoryImportFile(name: "MEMORY.md", text: "# User Profile\n每天早上跑步")])
        XCTAssertEqual(store.phase, .preview)
        XCTAssertEqual(store.found, 3)
        XCTAssertEqual(store.chosen.map(\.text), ["每天早上跑步"])
        let uploads = await server.uploads
        XCTAssertEqual(uploads, ["# User Profile\n每天早上跑步"])
        let request = await server.sent.first { $0["type"] == .string("memory.import.preview.read") }
        XCTAssertEqual(
            request?["payload"],
            .object(["source": .string("codex"), "files": .array([.object(["name": .string("MEMORY.md"), "contentRef": .string("upload-1")])])])
        )

        store.toggle(store.items[1])
        XCTAssertEqual(store.chosen.count, 1)
        store.toggle(store.items[2])
        XCTAssertEqual(store.chosen.map(\.text), ["每天早上跑步", "在吃降压药"])

        let committed = await store.commit(reason: "导入 2 条记忆")
        XCTAssertTrue(committed)
        XCTAssertEqual(store.phase, .done(2))
        let commit = await server.sent.first { $0["type"] == .string("memory.import.commit") }
        XCTAssertEqual(
            commit?["payload"],
            .object([
                "batchId": .string("memory-import-test"),
                "source": .string("codex"),
                "items": .array([
                    .object(["contentRef": .string("memory-import:private:a"), "category": .string("preference"), "subCategory": .null]),
                    .object(["contentRef": .string("memory-import:sensitive:c"), "category": .string("health"), "subCategory": .null]),
                ]),
            ])
        )
    }

    func testPastedAnswerIsImportedInOneCommandWithoutAPreview() async throws {
        let server = TransferServer(
            overview: #"{"payload":{"imports":[{"batchId":"memory-import-paste","source":"assistant","itemCount":3,"createdAt":"2026-12-07T00:00:00.000Z","undone":false}]}}"#
        )
        let store = MemoryImportStore(
            gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }),
            makeBatchId: { "memory-import-paste" }
        )
        await store.paste("- 我住在东京\r\n- 我喜欢跑步\r- 我女儿上二年级\u{0007}", name: "AI", reason: "r")
        XCTAssertEqual(store.phase, .done(3))
        let sent = await server.sent
        XCTAssertNil(sent.first { $0["type"] == .string("memory.import.preview.read") })
        let command = try XCTUnwrap(sent.first { $0["type"] == .string("memory.import.paste") })
        XCTAssertEqual(command["payload"], .object([
            "batchId": .string("memory-import-paste"),
            "text": .string("- 我住在东京\n- 我喜欢跑步\n- 我女儿上二年级"),
        ]))
        let uploads = await server.uploads
        XCTAssertTrue(uploads.isEmpty)
    }

    func testPastingNothingNewOrTooMuchSaysSoInsteadOfImporting() async {
        let server = TransferServer(overview: #"{"payload":{"imports":[]}}"#)
        let store = MemoryImportStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        await store.paste("- 我住在东京", name: "AI", reason: "r")
        XCTAssertEqual(store.phase, .problem(.nothingFound))
        await store.paste("  \n ", name: "AI", reason: "r")
        XCTAssertEqual(store.phase, .problem(.nothingFound))
        let long = String(repeating: "长", count: ClientCapabilities.memoryImportPasteMaximum + 1)
        await store.paste(long, name: "AI", reason: "r")
        XCTAssertEqual(store.phase, .problem(.tooLong(name: "AI", maximum: ClientCapabilities.memoryImportPasteMaximum)))
        let sent = await server.sent
        XCTAssertEqual(sent.filter { $0["type"] == .string("memory.import.paste") }.count, 1)
    }

    func testImportStopsBeforeUploadingWhenAFileIsTooLongOrThereAreTooManyFiles() async {
        let server = TransferServer(preview: Self.preview)
        let store = MemoryImportStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        let long = String(repeating: "a", count: ClientCapabilities.textUploadMaximumCharacters + 1)
        await store.preview(.codex, files: [MemoryImportFile(name: "big.md", text: long)])
        XCTAssertEqual(store.phase, .problem(.tooLong(name: "big.md", maximum: ClientCapabilities.textUploadMaximumCharacters)))
        let many = (0...ClientCapabilities.memoryImportFilesMaximum).map { MemoryImportFile(name: "\($0).md", text: "x") }
        await store.preview(.codex, files: many)
        XCTAssertEqual(store.phase, .problem(.tooManyFiles(ClientCapabilities.memoryImportFilesMaximum)))
        let uploads = await server.uploads
        XCTAssertEqual(uploads, [])
    }

    func testImportSaysTheFileWasUnreadableWhenTheServerCouldNotReadAnyFile() async {
        let server = TransferServer(preview: #"{"payload":{"files":[{"name":"old.json","state":"unreadable","found":0}],"found":0,"items":[]}}"#)
        let store = MemoryImportStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
        await store.preview(.himawari, files: [MemoryImportFile(name: "old.json", text: "not json")])
        XCTAssertEqual(store.phase, .problem(.unreadable))
    }

    private func decodeStatus(_ json: String) throws -> ServerStatus {
        try JSONDecoder().decode(ServerStatus.self, from: Data(json.utf8))
    }

    private let statusHost = #""host":{"cpuCores":4,"cpuUsedPercent":12.5,"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":14318063616,"uptimeSeconds":432000,"serviceStartedAt":"2026-11-30T03:41:03.000Z"}"#

    func testServerStatusNamesTheBrokenPartAndShowsTheMachineAndTheRelease() throws {
        let status = try decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"sqlite","required":true,"status":"healthy","reasonCode":null},{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_ROUTE_UNREACHABLE"},{"name":"authority","required":true,"status":"healthy","reasonCode":null}],"deployment":{"name":"2026-11-30-fiftysecond","installedAt":"2026-11-30T03:40:00.000Z"},"#
            + statusHost
            + #","disk":{"availableBytes":141120000000,"totalBytes":206900000000},"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let report = ServerStatusReport(status, now: Date(timeIntervalSince1970: 1_795_237_200))
        XCTAssertEqual(report.summary.level, .bad)
        XCTAssertEqual(report.summary.title, M.statusPartsDown([M.statusPartName("model-provider")]))
        XCTAssertEqual(report.summary.detail, M.statusChatsFailUntilBack)
        XCTAssertEqual(report.services.map(\.title), ["service", "model-provider", "sqlite", "authority"].map(M.statusPartName))
        XCTAssertEqual(report.services.map(\.level), [.good, .bad, .good, .good])
        XCTAssertEqual(report.services[1].detail, M.statusReason("MODEL_ROUTE_UNREACHABLE"))
        XCTAssertNotEqual(report.services[1].detail, "MODEL_ROUTE_UNREACHABLE")
        XCTAssertEqual(report.hardware.map(\.title), [M.statusProcessor, M.statusMemory, M.statusDisk, M.statusUptime])
        XCTAssertEqual(report.hardware.map(\.level), [.good, .good, .good, nil])
        XCTAssertEqual(report.deployment.map(\.title), [M.statusDeployed])
        XCTAssertEqual(report.deployment.first?.detail, "2026-11-30-fiftysecond")
    }

    func testServerStatusIsGreenOnlyWhenEveryPartIsNormalAndRedWhenARequiredPartIsDown() throws {
        let healthy = try decodeStatus(#"{"live":true,"ready":true,"status":"healthy","dependencies":[{"name":"authority","required":true,"status":"healthy","reasonCode":null}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let good = ServerStatusReport(healthy)
        XCTAssertEqual(good.summary.level, .good)
        XCTAssertEqual(good.summary.title, M.statusAllNormal)
        XCTAssertEqual(ServerStatusLevel.good.color, .green)
        XCTAssertTrue(good.hardware.isEmpty)
        XCTAssertTrue(good.deployment.isEmpty)

        let authorityDown = try decodeStatus(#"{"live":true,"ready":false,"status":"not_ready","dependencies":[{"name":"authority","required":true,"status":"blocked","reasonCode":"AUTHORITY_UNAVAILABLE"}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let bad = ServerStatusReport(authorityDown)
        XCTAssertEqual(bad.summary.level, .bad)
        XCTAssertEqual(bad.summary.detail, M.statusPartsDown([M.statusPartName("authority")]))
        XCTAssertEqual(bad.services.first?.level, .bad)
        XCTAssertEqual(ServerStatusLevel.bad.color, .red)
    }

    func testServerStatusShowsARefusedModelCallInRedWithItsCauseSinceWhenAndWhetherAnAlertWent() throws {
        let now = Date(timeIntervalSince1970: 1_795_237_200)
        let since = "2026-11-30T03:27:00.000Z"
        let refused = try decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_SERVICE_REFUSED_403","since":"2026-11-30T03:27:00.000Z","alertedAt":null},{"name":"authority","required":true,"status":"healthy","reasonCode":null}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let report = ServerStatusReport(refused, now: now)
        let moment = M.statusMoment(try XCTUnwrap(Timestamp.parse(since)), now: now)
        XCTAssertEqual(report.summary.level, .bad)
        XCTAssertEqual(report.services.first?.level, .bad)
        XCTAssertEqual(report.services.first?.detail, M.statusReasonSince(M.statusModelRefused(403), since: moment, alerted: false))
        XCTAssertTrue(M.statusModelRefused(403).contains("403"))

        let alerted = try decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_SERVICE_REFUSED_403","since":"2026-11-30T03:27:00.000Z","alertedAt":"2026-11-30T03:32:00.000Z"}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        XCTAssertEqual(ServerStatusReport(alerted, now: now).services.first?.detail, M.statusReasonSince(M.statusModelRefused(403), since: moment, alerted: true))

        let outOfCredit = try decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_SERVICE_QUOTA_EXCEEDED","since":"2026-11-30T03:27:00.000Z","alertedAt":null}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let outOfCreditReason = try XCTUnwrap(M.statusReason("MODEL_SERVICE_QUOTA_EXCEEDED"))
        XCTAssertFalse(outOfCreditReason.contains("MODEL_SERVICE"))
        XCTAssertEqual(ServerStatusReport(outOfCredit, now: now).services.first?.detail, M.statusReasonSince(outOfCreditReason, since: moment, alerted: false))

        let back = try decodeStatus(#"{"live":true,"ready":true,"status":"healthy","dependencies":[{"name":"model-provider","required":false,"status":"healthy","reasonCode":null,"since":null,"alertedAt":null}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let good = ServerStatusReport(back, now: now)
        XCTAssertEqual(good.summary.level, .good)
        XCTAssertNil(good.services.first?.detail)
    }

    func testServerStatusSaysInWordsWhyAutomaticChecksStoppedAnswering() throws {
        let now = Date(timeIntervalSince1970: 1_795_237_200)
        let report = { (status: String, reason: String) throws -> ServerStatusReport in
            ServerStatusReport(try self.decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"authority","required":true,"status":"healthy","reasonCode":null},{"name":"judgment","required":false,"status":"\#(status)","reasonCode":\#(reason),"since":null,"alertedAt":null}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#), now: now)
        }
        for code in ["JUDGMENT_TIMED_OUT", "JUDGMENT_MODEL_MISSING", "JUDGMENT_NOT_SENT", "JUDGMENT_ANSWER_INVALID", "MODEL_SERVICE_REFUSED_402", "MODEL_ROUTE_UNREACHABLE"] {
            let row = try XCTUnwrap(try report("degraded", "\"\(code)\"").services.first)
            XCTAssertEqual(row.title, M.statusPartName("judgment"))
            XCTAssertNotEqual(row.title, "judgment")
            XCTAssertEqual(row.level, .warning)
            let detail = try XCTUnwrap(row.detail)
            XCTAssertFalse(detail.contains(code), "the row shows the code \(code) instead of words")
        }
        let answering = try XCTUnwrap(try report("healthy", "null").services.first)
        XCTAssertEqual(answering.level, .good)
        XCTAssertNil(answering.detail)
    }

    private func aboutStatus(dependencies: String = "", live: Bool = true, ready: Bool = true, processor: Double = 12.5, freeMemory: Int64 = 14_318_063_616) throws -> ServerStatusReport {
        ServerStatusReport(try decodeStatus(#"{"live":\#(live),"ready":\#(ready),"status":"\#(ready ? "degraded" : "not_ready")","dependencies":[{"name":"authority","required":true,"status":"healthy","reasonCode":null}\#(dependencies)],"deployment":null,"host":{"cpuCores":4,"cpuUsedPercent":\#(processor),"loadAverage":1.22,"memoryTotalBytes":25769803776,"memoryAvailableBytes":\#(freeMemory),"uptimeSeconds":432000,"serviceStartedAt":"2026-11-30T03:41:03.000Z"},"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#))
    }

    func testTheAboutPageSaysWhichJudgmentStoppedAndWhatThatChanges() throws {
        let slow = #",{"name":"judgment","required":false,"status":"degraded","reasonCode":"JUDGMENT_TIMED_OUT","affected":["recallPick"]}"#
        let report = try aboutStatus(dependencies: slow)
        XCTAssertEqual(report.service.value, M.aboutServiceWorks(except: 1))
        XCTAssertEqual(report.service.why, M.aboutServiceRecallPickWhy("JUDGMENT_TIMED_OUT"))
        XCTAssertEqual(report.summary.title, M.statusPartsDown([try XCTUnwrap(M.judgmentName("recallPick"))]))
        XCTAssertEqual(report.summary.detail, M.statusRecallPickEffect)
        XCTAssertTrue(report.services.map(\.title).contains(try XCTUnwrap(M.judgmentName("recallPick"))))

        let purchase = try aboutStatus(dependencies: slow.replacingOccurrences(of: "recallPick", with: "purchase"))
        XCTAssertEqual(purchase.service.why, M.statusPartsDown([try XCTUnwrap(M.judgmentName("purchase"))]))
        XCTAssertNotEqual(purchase.summary.detail, M.statusRecallPickEffect)

        let olderServer = try aboutStatus(dependencies: slow.replacingOccurrences(of: #","affected":["recallPick"]"#, with: ""))
        XCTAssertEqual(olderServer.service.why, M.statusPartsDown([M.statusPartName("judgment")]))

        let several = try aboutStatus(dependencies: slow.replacingOccurrences(of: #"["recallPick"]"#, with: #"["recallPick","purchase"]"#))
        XCTAssertEqual(several.service.value, M.aboutServiceWorks(except: 1))
        let row = try XCTUnwrap(several.services.first { $0.title == M.statusPartName("judgment") })
        XCTAssertTrue(row.detail?.contains(try XCTUnwrap(M.judgmentName("purchase"))) == true)
    }

    func testABusyProcessorIsNotAServiceProblemButShortMemoryIs() throws {
        let busy = try aboutStatus(processor: 97)
        XCTAssertEqual(busy.service, ServerStatusReport.Service(value: M.aboutServiceNormal, why: nil))
        XCTAssertEqual(busy.summary.level, .good)
        XCTAssertEqual(busy.summary.detail, M.statusProcessorBusy)
        XCTAssertEqual(busy.hardware.first?.level, .warning)

        let calm = try aboutStatus()
        XCTAssertEqual(calm.service, ServerStatusReport.Service(value: M.aboutServiceNormal, why: nil))
        XCTAssertNil(calm.summary.detail)

        let short = try aboutStatus(processor: 97, freeMemory: 1_000_000_000)
        XCTAssertEqual(short.service, ServerStatusReport.Service(value: M.aboutServiceWorks(except: 1), why: M.statusHardwareTight(M.statusMemory)))
    }

    func testTheAboutPageSaysItCannotAnswerOnlyWhenChatsReallyFail() throws {
        let unreachable = try aboutStatus(dependencies: #",{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"MODEL_ROUTE_UNREACHABLE"}"#)
        XCTAssertEqual(unreachable.service, ServerStatusReport.Service(value: M.aboutServiceCannotAnswer, why: M.aboutServiceModelWhy("MODEL_ROUTE_UNREACHABLE")))
        XCTAssertEqual(M.aboutServiceModelWhy("MODEL_SERVICE_QUOTA_EXCEEDED"), M.statusReason("MODEL_SERVICE_QUOTA_EXCEEDED"))

        let down = try aboutStatus(dependencies: #",{"name":"sqlite","required":true,"status":"unavailable","reasonCode":"NOT_STARTED"}"#, ready: false)
        XCTAssertEqual(down.service, ServerStatusReport.Service(value: M.aboutServiceCannotAnswer, why: M.statusPartsDown([M.statusPartName("sqlite")])))

        let search = try aboutStatus(dependencies: #",{"name":"memory-embedding","required":false,"status":"degraded","reasonCode":null},{"name":"judgment","required":false,"status":"degraded","reasonCode":"JUDGMENT_TIMED_OUT","affected":["recallPick"]}"#)
        XCTAssertEqual(search.service.value, M.aboutServiceWorks(except: 2))

        XCTAssertEqual(AboutPage.service(.failed(.notResponding)), ServerStatusReport.Service(value: M.statusFailureTitle(.notResponding), why: nil))
    }

    func testServerStatusDoesNotCallAPartBrokenWhenNothingCheckedIt() throws {
        let unchecked = try decodeStatus(#"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"model-provider","required":false,"status":"unavailable","reasonCode":"NOT_CHECKED"}],"deployment":null,"host":null,"disk":null,"generatedAt":"2026-11-30T05:00:00.000Z"}"#)
        let report = ServerStatusReport(unchecked)
        XCTAssertEqual(report.services.first?.level, .unchecked)
        XCTAssertEqual(report.services.first?.value, M.statusLevelValue(.unchecked))
        XCTAssertEqual(report.summary.level, .good)
    }

    private func memoryBackgroundStatus(_ state: String, dependency: String, reason: String, queue: String, retries: String = "[]", gaveUp: Int = 0) -> String {
        #"{"live":true,"ready":true,"status":"degraded","dependencies":[{"name":"authority","required":true,"status":"healthy","reasonCode":null},{"name":"memory-background","required":false,"status":"\#(dependency)","reasonCode":\#(reason),"since":"2026-11-30T03:28:00.000Z","alertedAt":null}],"deployment":null,"host":null,"disk":null,"memoryBackground":{"state":"\#(state)","since":"2026-11-30T03:28:00.000Z","alertedAt":null,"checkEveryMs":60000,"lateAfterMs":120000,"lastPassAt":"2026-11-30T04:59:00.000Z","nextPassAt":"2026-11-30T05:00:30.000Z","working":null,"workingSince":null,"queue":\#(queue),"dream":{"state":"waiting","dueSince":null,"lastCompletedAt":null,"ownerMessagesSince":0,"ownerMessagesNeeded":24,"late":false},"retries":\#(retries),"completedLastDay":6,"gaveUpLastDay":\#(gaveUp),"gaveUpAfterAttempts":3,"checkedAt":"2026-11-30T05:00:00.000Z"},"generatedAt":"2026-11-30T05:00:00.000Z"}"#
    }

    func testServerStatusShowsBackgroundMemoryUpkeepYellowWhenWorkWaitsTooLongAndRedWhenItIsNotRunning() throws {
        let now = Date(timeIntervalSince1970: 1_795_237_200)
        let late = #"[{"name":"memory-cascade","count":3,"oldestAt":"2026-11-30T03:28:00.000Z","more":false,"late":true}]"#
        let backlog = ServerStatusReport(try decodeStatus(memoryBackgroundStatus("backlog", dependency: "degraded", reason: #""MEMORY_BACKGROUND_BACKLOG""#, queue: late)), now: now)
        let row = try XCTUnwrap(backlog.services.first { $0.title == M.memoryBackgroundName })
        XCTAssertTrue(row.opensMemoryBackground)
        XCTAssertEqual(row.level, .warning)
        XCTAssertEqual(row.value, M.memoryBackgroundValue("backlog"))
        XCTAssertTrue(row.detail?.contains("3") == true, "the backlog row does not count what waits: \(row.detail ?? "nil")")
        XCTAssertEqual(backlog.summary.level, .warning)
        XCTAssertEqual(backlog.summary.title, M.memoryBackgroundSummary("backlog")?.title)

        let stopped = ServerStatusReport(try decodeStatus(memoryBackgroundStatus("not_running", dependency: "unavailable", reason: #""MEMORY_BACKGROUND_NOT_RUNNING""#, queue: late)), now: now)
        XCTAssertEqual(stopped.services.first { $0.title == M.memoryBackgroundName }?.level, .bad)
        XCTAssertEqual(stopped.summary.level, .bad)
        XCTAssertEqual(stopped.summary.title, M.memoryBackgroundSummary("not_running")?.title)

        let normal = ServerStatusReport(try decodeStatus(memoryBackgroundStatus("normal", dependency: "healthy", reason: "null", queue: #"[{"name":"memory-cascade","count":0,"oldestAt":null,"more":false,"late":false}]"#)), now: now)
        XCTAssertEqual(normal.services.first { $0.title == M.memoryBackgroundName }?.level, .good)
        XCTAssertNil(normal.services.first { $0.title == M.memoryBackgroundName }?.detail)
        XCTAssertEqual(normal.summary.title, M.statusAllNormal)
    }

    func testTheDemoServerStatusUsesTheSameClockEveryLaunchSoTheAuditCanFindARowAgain() throws {
        let wrapper = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ManageDemo.serverStatus(.retry).utf8)) as? [String: Any])
        let payload = try JSONSerialization.data(withJSONObject: try XCTUnwrap(wrapper["payload"]))
        let status = try JSONDecoder().decode(ServerStatus.self, from: payload)
        let retry = try XCTUnwrap(status.memoryBackground?.retries.first)
        let failedAt = try XCTUnwrap(Timestamp.parse(retry.failedAt))
        let retryAt = try XCTUnwrap(Timestamp.parse(retry.retryAt))
        let calendar = Calendar.current
        let noon = try XCTUnwrap(calendar.date(byAdding: .hour, value: 12, to: calendar.startOfDay(for: Date())))
        XCTAssertEqual(failedAt, noon.addingTimeInterval(-4 * 60), "demo times follow the wall clock, so the same row reads differently each time the app is launched")
        XCTAssertEqual(retryAt, noon.addingTimeInterval(2 * 60))
    }

    func testTheUpkeepPageListsWhatWaitsAndEachRetryWithItsCauseAndCost() throws {
        let now = Date(timeIntervalSince1970: 1_795_237_200)
        let status = try decodeStatus(memoryBackgroundStatus(
            "retrying",
            dependency: "degraded",
            reason: #""MEMORY_BACKGROUND_RETRYING""#,
            queue: #"[{"name":"memory-episode","count":0,"oldestAt":null,"more":false,"late":false},{"name":"memory-cascade","count":2,"oldestAt":"2026-11-30T03:28:00.000Z","more":false,"late":true}]"#,
            retries: #"[{"name":"memory-cascade","failures":2,"failedAt":"2026-11-30T04:56:00.000Z","retryAt":"2026-11-30T05:02:00.000Z","code":"AI_GATEWAY_AUTH_REJECTED","charged":false}]"#))
        let report = MemoryBackgroundReport(try XCTUnwrap(status.memoryBackground), now: now)
        XCTAssertEqual(report.summary.level, .warning)
        XCTAssertEqual(report.waiting.map(\.title), ["memory-cascade", "memory-dream", "memory-episode"].map(M.memoryWorkName))
        XCTAssertEqual(report.waiting.map(\.level), [.warning, nil, nil])
        XCTAssertEqual(report.waiting.last?.detail, M.memoryNothingToSummarize)
        XCTAssertEqual(report.retries.count, 1)
        XCTAssertTrue(report.retries[0].detail?.contains(M.memoryFailureReason("AI_GATEWAY_AUTH_REJECTED")) == true)
        XCTAssertNotEqual(M.memoryFailureReason("AI_GATEWAY_AUTH_REJECTED"), "AI_GATEWAY_AUTH_REJECTED")
        XCTAssertEqual(report.lastDay.map(\.value), [M.memoryBatches(6), M.memoryBatches(0)])
        XCTAssertEqual(report.lastDay.map(\.level), [nil, nil])

        let gaveUp = MemoryBackgroundReport(try XCTUnwrap(try decodeStatus(memoryBackgroundStatus("gave_up", dependency: "degraded", reason: #""MEMORY_BACKGROUND_GAVE_UP""#, queue: "[]", gaveUp: 1)).memoryBackground), now: now)
        XCTAssertTrue(gaveUp.retries.isEmpty)
        XCTAssertEqual(gaveUp.lastDay.last?.level, .warning)
        XCTAssertEqual(gaveUp.lastDay.last?.title, M.memoryGaveUp(3))
    }

    func testServerStatusTurnsYellowThenRedAsDiskOrMemoryRunsOut() {
        XCTAssertEqual(ServerStatusReport.level(free: 50, total: 100), .good)
        XCTAssertEqual(ServerStatusReport.level(free: 9, total: 100), .warning)
        XCTAssertEqual(ServerStatusReport.level(free: 4, total: 100), .bad)
        XCTAssertEqual(ServerStatusReport.level(free: 0, total: 0), .unchecked)
    }

    func testServerStatusSaysTheServerIsNotRespondingSinceWhenAndKeepsTheLastNormalTime() async {
        let defaults = freshDefaults("server-status-not-responding")
        var clock = Date(timeIntervalSince1970: 1_800_000_000)
        let server = ScriptedStatusServer([
            statusReply("healthy"),
            .success(DeviceResponse(status: 502, body: Data())),
            .failure(URLError(.timedOut)),
            statusReply("degraded"),
        ])
        let store = ServerStatusStore(gateway: ManageGateway(transport: server), defaults: defaults, now: { clock })

        await store.load()
        let healthyAt = clock
        XCTAssertEqual(store.lastHealthyAt, healthyAt)
        XCTAssertNil(store.unreachableSince)

        clock = healthyAt.addingTimeInterval(120)
        await store.load()
        XCTAssertEqual(store.phase, .failed(.notResponding))
        XCTAssertEqual(store.unreachableSince, healthyAt.addingTimeInterval(120))
        XCTAssertEqual(store.lastHealthyAt, healthyAt)

        clock = healthyAt.addingTimeInterval(130)
        await store.load()
        XCTAssertEqual(store.phase, .failed(.notResponding))
        XCTAssertEqual(store.unreachableSince, healthyAt.addingTimeInterval(120))

        clock = healthyAt.addingTimeInterval(140)
        await store.load()
        guard case .loaded(let status) = store.phase else { return XCTFail("expected a loaded status") }
        XCTAssertEqual(status.status, "degraded")
        XCTAssertNil(store.unreachableSince)
        XCTAssertEqual(store.lastHealthyAt, healthyAt)

        let reopened = ServerStatusStore(gateway: ManageGateway(transport: ScriptedStatusServer([])), defaults: defaults)
        XCTAssertEqual(reopened.lastHealthyAt, healthyAt)
    }

    func testServerStatusBlamesTheDeviceWhenItIsOfflineAndNamesARefusal() async {
        let offline = ServerStatusStore(
            gateway: ManageGateway(transport: ScriptedStatusServer([.failure(URLError(.notConnectedToInternet))])),
            defaults: freshDefaults("server-status-offline"))
        await offline.load()
        XCTAssertEqual(offline.phase, .failed(.offline))
        XCTAssertNil(offline.unreachableSince)
        XCTAssertNil(offline.lastHealthyAt)
        XCTAssertNil(ServerStatusPage.lastHealthyLine(offline.lastHealthyAt))

        let refused = ServerStatusStore(
            gateway: ManageGateway(transport: ScriptedStatusServer([.success(DeviceResponse(status: 401, body: Data(#"{"error":{"code":"DEVICE_UNAUTHORIZED"}}"#.utf8)))])),
            defaults: freshDefaults("server-status-refused"))
        await refused.load()
        XCTAssertEqual(refused.phase, .failed(.refused))

        XCTAssertNotEqual(M.statusFailureTitle(.offline), M.statusFailureTitle(.notResponding))
        XCTAssertNotEqual(M.statusFailureTitle(.refused), M.statusFailureTitle(.notResponding))
    }

    func testServerStatusRetriesAfterAFailureAndRefreshesEveryFewSecondsWhileReachable() async {
        let waits = WaitLog()
        let store = ServerStatusStore(
            gateway: ManageGateway(transport: ScriptedStatusServer([
                .success(DeviceResponse(status: 503, body: Data())),
                statusReply("healthy"),
            ])),
            defaults: freshDefaults("server-status-refresh"),
            sleep: { seconds in
                if await waits.record(seconds) >= 2 { throw CancellationError() }
            })
        await store.keepFresh()
        let recorded = await waits.seconds
        XCTAssertEqual(recorded, [ServerStatusStore.retryAfterFailureSeconds, ServerStatusStore.refreshWhileReachableSeconds])
        XCTAssertLessThanOrEqual(ServerStatusStore.refreshWhileReachableSeconds, 5)
    }

    func testServerStatusShowsTheLastNormalTimeWithADefinition() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let line = ServerStatusPage.lastHealthyLine(now.addingTimeInterval(-300), now: now)
        XCTAssertEqual(line?.title, M.statusLastHealthy)
        XCTAssertEqual(line?.value, now.addingTimeInterval(-300).formatted(date: .omitted, time: .shortened))
    }
}
