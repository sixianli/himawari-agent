#if os(macOS) || os(Linux)
import Foundation

public enum MacDriverFailure: Error, Sendable, Equatable {
    case notInThisApp
    case ended(String)
    case noAnswer(String)
    case refused(String)
}

public actor MacDriver {
    static let keptErrorBytes = 4_000

    public nonisolated let pid: Int32
    private let process: Process
    private let input: FileHandle
    private let manifestFile: URL
    private var waiting: [Int: CheckedContinuation<MacDriverAnswer, Error>] = [:]
    private var lines = MacDriverLines()
    private var errors = Data()
    private var lastId = 0
    private var ended = false

    private init(process: Process, input: FileHandle, manifestFile: URL) {
        self.process = process
        self.input = input
        self.manifestFile = manifestFile
        pid = process.processIdentifier
    }

    public static func start(_ setup: MacDriverSetup, clientVersion: String, within limit: Duration = .seconds(20)) async throws -> MacDriver {
        guard FileManager.default.isExecutableFile(atPath: setup.executable.path) else { throw MacDriverFailure.notInThisApp }
        let manifestFile = FileManager.default.temporaryDirectory.appendingPathComponent("himawari-mac-driver-\(UUID().uuidString).json")
        guard FileManager.default.createFile(atPath: manifestFile.path, contents: try JSONEncoder().encode(setup.manifest), attributes: [.posixPermissions: 0o600]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let process = Process()
        let input = Pipe()
        let output = Pipe()
        let errors = Pipe()
        process.executableURL = setup.executable
        process.arguments = MacDriverSetup.arguments
        process.environment = setup.environment(manifestFile: manifestFile, inheriting: ProcessInfo.processInfo.environment)
        process.currentDirectoryURL = FileManager.default.temporaryDirectory
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        keepAliveWhenTheDriverIsGone(input.fileHandleForWriting)
        do {
            try process.run()
        } catch {
            try? FileManager.default.removeItem(at: manifestFile)
            throw error
        }
        let driver = MacDriver(process: process, input: input.fileHandleForWriting, manifestFile: manifestFile)
        let answers = pieces(of: output.fileHandleForReading)
        let complaints = pieces(of: errors.fileHandleForReading)
        Task { for await data in complaints { await driver.complained(data) } }
        Task {
            for await data in answers { await driver.received(data) }
            await driver.finished()
        }
        do {
            _ = try await driver.ask("initialize", [
                "protocolVersion": .string("2025-06-18"),
                "capabilities": .object([:]),
                "clientInfo": .object(["name": .string("himawari"), "version": .string(clientVersion)]),
            ], within: limit)
            try await driver.send(["jsonrpc": .string("2.0"), "method": .string("notifications/initialized")])
        } catch {
            await driver.stop()
            throw error
        }
        return driver
    }

    public func call(_ tool: String, _ arguments: JSONObject = [:], within limit: Duration = .seconds(30)) async throws -> MacDriverAnswer {
        try await ask("tools/call", ["name": .string(tool), "arguments": .object(arguments)], within: limit)
    }

    public func stop() async {
        try? input.close()
        for _ in 0..<30 where process.isRunning { try? await Task.sleep(for: .milliseconds(100)) }
        if process.isRunning { process.terminate() }
        for _ in 0..<20 where process.isRunning { try? await Task.sleep(for: .milliseconds(100)) }
        if process.isRunning { kill(pid, SIGKILL) }
        finished()
    }

    private func ask(_ method: String, _ parameters: JSONObject, within limit: Duration) async throws -> MacDriverAnswer {
        guard !ended else { throw MacDriverFailure.ended(complaint) }
        lastId += 1
        let id = lastId
        let clock = Task {
            try await Task.sleep(for: limit)
            self.settle(id, .failure(MacDriverFailure.noAnswer(parameters["name"]?.string ?? method)))
        }
        defer { clock.cancel() }
        return try await withCheckedThrowingContinuation { continuation in
            waiting[id] = continuation
            do {
                try send(["jsonrpc": .string("2.0"), "id": .number(Double(id)), "method": .string(method), "params": .object(parameters)])
            } catch {
                settle(id, .failure(MacDriverFailure.ended(complaint)))
            }
        }
    }

    private func send(_ message: JSONObject) throws {
        var line = try JSONEncoder().encode(message)
        line.append(0x0A)
        try input.write(contentsOf: line)
    }

    private func received(_ data: Data) {
        for line in lines.add(data) {
            switch MacDriverReply(line: line) {
            case let .answer(id, answer): settle(id, .success(answer))
            case let .problem(id, message): settle(id, .failure(MacDriverFailure.refused(message)))
            case .other: break
            }
        }
    }

    private func complained(_ data: Data) {
        errors.append(data)
        errors = Data(errors.suffix(Self.keptErrorBytes))
    }

    private func finished() {
        ended = true
        try? FileManager.default.removeItem(at: manifestFile)
        for id in Array(waiting.keys) { settle(id, .failure(MacDriverFailure.ended(complaint))) }
    }

    private func settle(_ id: Int, _ result: Result<MacDriverAnswer, Error>) {
        waiting.removeValue(forKey: id)?.resume(with: result)
    }

    private var complaint: String { String(decoding: errors, as: UTF8.self) }

    private static func pieces(of handle: FileHandle) -> AsyncStream<Data> {
        AsyncStream { continuation in
            handle.readabilityHandler = { handle in
                let data = handle.availableData
                if data.isEmpty {
                    handle.readabilityHandler = nil
                    continuation.finish()
                } else {
                    continuation.yield(data)
                }
            }
        }
    }

    private static func keepAliveWhenTheDriverIsGone(_ handle: FileHandle) {
        #if os(macOS)
        _ = fcntl(handle.fileDescriptor, F_SETNOSIGPIPE, 1)
        #else
        signal(SIGPIPE, SIG_IGN)
        #endif
    }
}
#endif
