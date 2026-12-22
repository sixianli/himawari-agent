import Foundation
import HimawariCore
import Observation

@MainActor
@Observable
public final class DataExportStore {
    public struct Progress: Equatable, Sendable {
        public let stage: String
        public let done: Int
        public let total: Int
    }

    public struct Ready: Equatable, Sendable {
        public let archive: DataExportArchive
        public let expiresAt: Date?
    }

    public enum Phase: Equatable {
        case loading
        case unreachable
        case idle
        case running(Progress?)
        case ready(Ready)
        case failed(String?)
    }

    public enum Saving: Equatable {
        case none
        case downloading(received: Int)
        case downloaded(URL)
        case interrupted
        case damaged
        case saved
    }

    public enum Problem: Equatable {
        case start
        case remove
    }

    struct Status: Decodable {
        struct Progress: Decodable {
            let stage: String
            let textsRead: Int
            let textsTotal: Int
        }

        struct Result: Decodable {
            let fileName: String
            let sizeBytes: Int
            let sha256: String
            let expiresAt: String
        }

        let exportId: String?
        let state: String
        let failureCode: String?
        let progress: Progress?
        let result: Result?
    }

    public private(set) var phase: Phase = .loading
    public private(set) var saving: Saving = .none
    public private(set) var problem: Problem?
    public private(set) var round = 0

    @ObservationIgnored private let gateway: ManageGateway
    @ObservationIgnored private let downloader: DataExportDownloader
    @ObservationIgnored private let wait: @Sendable () async throws -> Void
    @ObservationIgnored private var starting = false

    public init(
        gateway: ManageGateway,
        downloader: DataExportDownloader,
        wait: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(1)) }
    ) {
        self.gateway = gateway
        self.downloader = downloader
        self.wait = wait
    }

    public var running: Bool {
        if case .running = phase { return true }
        return false
    }

    public func follow() async {
        while !Task.isCancelled {
            do {
                let data = try await gateway.read(.v2, "data.export.status.read", payload: ["exportId": .null])
                show(try JSONDecoder().decode(Snapshot<Status>.self, from: data).payload)
            } catch {
                if Task.isCancelled { return }
                if phase == .loading { phase = .unreachable }
            }
            guard running, (try? await wait()) != nil else { return }
        }
    }

    public func reload() {
        phase = .loading
        round += 1
    }

    public func start(reason: String) async {
        guard !running, !starting else { return }
        starting = true
        defer { starting = false }
        problem = nil
        do {
            _ = try await gateway.command(
                .v2,
                "data.export.start",
                payload: [:],
                options: ManageCommandOptions(risk: "medium", confirmReason: reason)
            )
            downloader.clear()
            saving = .none
            phase = .running(nil)
            round += 1
        } catch where Self.reachedServer(error) {
            problem = .start
        } catch {}
    }

    public func save() async {
        guard case .ready(let ready) = phase else { return }
        if case .downloading = saving { return }
        saving = .downloading(received: 0)
        do {
            let file = try await downloader.download(ready.archive) { [weak self] received in
                await self?.received(received, of: ready.archive.exportId)
            }
            guard phase == .ready(ready) else { return }
            saving = .downloaded(file)
        } catch DataExportDownloadError.damaged {
            saving = .damaged
        } catch DeviceAPIError.server(let status, _, _, _) where status == 404 {
            saving = .none
            reload()
        } catch {
            saving = .interrupted
        }
    }

    public func saved() {
        saving = .saved
    }

    public func removeFromServer() async {
        guard case .ready(let ready) = phase else { return }
        problem = nil
        do {
            _ = try await gateway.command(
                .v2,
                "data.export.cancel",
                payload: ["exportId": .string(ready.archive.exportId)],
                options: ManageCommandOptions(confirmReason: "")
            )
        } catch ManageGatewayError.rejected(let status, _, _) where status == 404 {
            reload()
            return
        } catch {
            problem = .remove
            return
        }
        downloader.clear()
        saving = .none
        phase = .idle
    }

    private func received(_ bytes: Int, of exportId: String) {
        guard case .ready(let ready) = phase, ready.archive.exportId == exportId, case .downloading = saving else { return }
        saving = .downloading(received: bytes)
    }

    private func show(_ status: Status) {
        switch status.state {
        case "running":
            phase = .running(status.progress.map { Progress(stage: $0.stage, done: $0.textsRead, total: $0.textsTotal) })
        case "ready":
            guard let exportId = status.exportId, let result = status.result else {
                phase = .failed(nil)
                return
            }
            phase = .ready(
                Ready(
                    archive: DataExportArchive(exportId: exportId, fileName: result.fileName, sizeBytes: result.sizeBytes, sha256: result.sha256),
                    expiresAt: Timestamp.parse(result.expiresAt)
                )
            )
        case "failed":
            phase = .failed(status.failureCode)
        default:
            phase = .idle
        }
    }

    private static func reachedServer(_ error: Error) -> Bool {
        error is ManageGatewayError || error is DeviceAPIError || error is URLError || error is HTTPExchangeError || error is DecodingError
    }
}
