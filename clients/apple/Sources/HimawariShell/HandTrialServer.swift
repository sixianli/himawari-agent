#if os(iOS) && canImport(ScreenCaptureKit)
import Foundation
import HimawariCore
import Network

@MainActor
final class HandTrialServer {
    private let secret = UUID().uuidString.lowercased()
    private let answerNote: (HandTrialNote) -> HandTrialScene
    private let currentScene: () -> HandTrialScene
    private var listener: NWListener?
    private var opening: CheckedContinuation<URL, any Error>?

    init(currentScene: @escaping () -> HandTrialScene, answerNote: @escaping (HandTrialNote) -> HandTrialScene) {
        self.currentScene = currentScene
        self.answerNote = answerNote
    }

    func open() async throws -> URL {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated {
                guard let self else { return connection.cancel() }
                connection.start(queue: .main)
                self.receive(on: connection, sofar: Data())
            }
        }
        listener.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated { self?.changed(to: state) }
        }
        return try await withCheckedThrowingContinuation { continuation in
            opening = continuation
            listener.start(queue: .main)
        }
    }

    func close() {
        listener?.cancel()
        listener = nil
    }

    private func changed(to state: NWListener.State) {
        switch state {
        case .ready:
            guard let port = listener?.port, let url = URL(string: "http://127.0.0.1:\(port.rawValue)/\(secret)") else { return }
            opening?.resume(returning: url)
            opening = nil
        case let .failed(error):
            opening?.resume(throwing: HandTrialProblem(words: "测试页开不起来：\(error)"))
            opening = nil
        case .cancelled:
            opening?.resume(throwing: HandTrialProblem(words: "测试页关了"))
            opening = nil
        default:
            break
        }
    }

    private func receive(on connection: NWConnection, sofar: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, ended, error in
            MainActor.assumeIsolated {
                guard let self, error == nil else { return connection.cancel() }
                let bytes = sofar + (data ?? Data())
                switch HandTrialRequest.read(bytes) {
                case let .whole(request):
                    connection.send(content: self.answer(request), completion: .contentProcessed { _ in connection.cancel() })
                case .needsMore where !ended:
                    self.receive(on: connection, sofar: bytes)
                case .needsMore, .refused:
                    connection.cancel()
                }
            }
        }
    }

    private func answer(_ request: HandTrialRequest) -> Data {
        switch (request.method, request.path) {
        case ("GET", "/\(secret)"):
            HandTrialRequest.answer("200 OK", type: "text/html; charset=utf-8", body: Data(HandTrialPage.html(base: "/\(secret)").utf8))
        case ("GET", "/\(secret)/scene"):
            answer(currentScene())
        case ("POST", "/\(secret)/note"):
            if let note = HandTrialNote(request.body) { answer(answerNote(note)) } else { Self.missing }
        default:
            Self.missing
        }
    }

    private func answer(_ scene: HandTrialScene) -> Data {
        HandTrialRequest.answer("200 OK", type: "application/json", body: (try? JSONEncoder().encode(scene)) ?? Data())
    }

    private static var missing: Data { HandTrialRequest.answer("404 Not Found", type: "text/plain", body: Data()) }
}
#endif
