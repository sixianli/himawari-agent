import Foundation

final class Watcher: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let name: String
    init(_ name: String) { self.name = name }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        (.useCredential, challenge.protectionSpace.serverTrust.map { URLCredential(trust: $0) })
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        (.useCredential, challenge.protectionSpace.serverTrust.map { URLCredential(trust: $0) })
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        for (index, part) in metrics.transactionMetrics.enumerated() {
            print("LAB_METRIC \(name) try=\(index) reused=\(part.isReusedConnection) protocol=\(part.networkProtocolName ?? "-") localPort=\(part.localPort ?? -1)")
        }
    }
}

func control(_ path: String, _ port: Int) async throws {
    let (data, _) = try await URLSession(configuration: .ephemeral).data(from: URL(string: "http://127.0.0.1:9000/\(path)?port=\(port)")!)
    print("LAB_CONTROL \(path) port=\(port) \(String(decoding: data, as: UTF8.self))")
}

func open(_ session: URLSession, _ port: Int, _ path: String, _ name: String) async -> Task<Void, Never>? {
    let started = Date()
    do {
        let (bytes, response) = try await session.bytes(for: URLRequest(url: URL(string: "https://127.0.0.1:\(port)/\(path)")!), delegate: Watcher(name))
        print("LAB_RESULT \(name) status=\((response as! HTTPURLResponse).statusCode) seconds=\(String(format: "%.2f", Date().timeIntervalSince(started)))")
        return Task { do { for try await _ in bytes {} } catch {} }
    } catch {
        print("LAB_RESULT \(name) error=\((error as NSError).code) seconds=\(String(format: "%.2f", Date().timeIntervalSince(started)))")
        return nil
    }
}

enum After { case oldLeftOpen, oldCancelled, newSession }

func trial(_ port: Int, _ kind: String, _ death: String, _ after: After) async {
    let name = "\(kind)/\(death)/\(after)"
    let session = URLSession(configuration: .default, delegate: Watcher(name + "/session"), delegateQueue: nil)
    let first = await open(session, port, "stream", name + "/first")
    try? await Task.sleep(for: .seconds(1))
    do { if death != "alive" { try await control(death, port) } } catch { print("LAB_CONTROL_FAILED \(error)") }
    try? await Task.sleep(for: .seconds(2))
    if after != .oldLeftOpen { first?.cancel() }
    if after == .oldCancelled { try? await Task.sleep(for: .seconds(0.3)) }
    let next = after == .newSession ? URLSession(configuration: .default, delegate: Watcher(name + "/session"), delegateQueue: nil) : session
    for attempt in 1...2 {
        let held = await open(next, port, "stream", "\(name)/reconnect\(attempt)")
        held?.cancel()
        if held != nil { break }
        try? await Task.sleep(for: .seconds(1))
    }
}

setvbuf(stdout, nil, _IOLBF, 0)
await withTaskGroup(of: Void.self) { group in
    var ports = ["h2": 9101, "http1": 9111]
    for kind in ["h2", "http1"] {
        for death in ["alive", "freeze", "drop"] {
            for after in [After.oldLeftOpen, .oldCancelled, .newSession] {
                let port = ports[kind]!
                ports[kind] = port + 1
                group.addTask { await trial(port, kind, death, after) }
            }
        }
    }
}
