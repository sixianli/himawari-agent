import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct VoiceHeard: Sendable, Equatable {
    public let fromMs: Int
    public let toMs: Int
    public let text: String
    public let isFinal: Bool

    public init(fromMs: Int, toMs: Int, text: String, isFinal: Bool) {
        self.fromMs = max(0, fromMs)
        self.toMs = max(self.fromMs, toMs)
        self.text = text
        self.isFinal = isFinal
    }

    var middleMs: Int { (fromMs + toMs) / 2 }
}

public enum VoiceCallEnd: String, Sendable, Equatable {
    case owner
    case quiet
    case phoneGone = "phone_gone"
    case microphone
    case elsewhere
    case credit
    case failed
    case closing
}

public struct VoiceKept: Sendable, Equatable {
    public let throughMs: Int
    public let ownerMessageId: String?
    public let reply: Int?
    public let replyMessageId: String?

    public init(throughMs: Int, ownerMessageId: String?, reply: Int?, replyMessageId: String?) {
        self.throughMs = throughMs
        self.ownerMessageId = ownerMessageId
        self.reply = reply
        self.replyMessageId = replyMessageId
    }
}

public enum VoiceInUse: Sendable, Equatable {
    case phone(why: VoiceMissing?)
    case machine
}

public enum VoiceMissing: String, Sendable, Equatable {
    case credit
    case unreachable
    case failed
}

public enum VoiceCallNews: Sendable, Equatable {
    case state(live: Bool, voice: VoiceInUse = .machine)
    case settle(throughMs: Int)
    case heard(VoiceHeard)
    case speaking(reply: Int, readsMessageId: String?, byPhone: Bool = false)
    case saying(reply: Int, text: String)
    case stop(reply: Int)
    case said(reply: Int)
    case kept(VoiceKept)
    case ended(VoiceCallEnd)

    public static func decode(_ data: Data) -> VoiceCallNews? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = object["type"] as? String
        else { return nil }
        let reply = object["reply"] as? Int
        let throughMs = (object["throughMs"] as? NSNumber).map { Int($0.doubleValue.rounded()) }
        switch type {
        case "state":
            let why = (object["why"] as? String).map { VoiceMissing(rawValue: $0) ?? .failed }
            let voice: VoiceInUse = object["voice"] as? String == "phone" ? .phone(why: why) : .machine
            return (object["state"] as? String).map { .state(live: $0 == "live", voice: voice) }
        case "settle":
            return throughMs.map(VoiceCallNews.settle)
        case "heard":
            guard let from = object["from"] as? Int, let to = object["to"] as? Int, let text = object["text"] as? String, let final = object["final"] as? Bool else { return nil }
            return .heard(VoiceHeard(fromMs: from, toMs: to, text: text, isFinal: final))
        case "speaking":
            return reply.map { .speaking(reply: $0, readsMessageId: object["readsMessageId"] as? String, byPhone: object["voice"] as? String == "phone") }
        case "saying":
            guard let reply, let text = object["text"] as? String else { return nil }
            return .saying(reply: reply, text: text)
        case "stop":
            return reply.map(VoiceCallNews.stop)
        case "said":
            return reply.map(VoiceCallNews.said)
        case "kept":
            return throughMs.map {
                .kept(VoiceKept(
                    throughMs: $0,
                    ownerMessageId: object["ownerMessageId"] as? String,
                    reply: reply,
                    replyMessageId: object["replyMessageId"] as? String
                ))
            }
        case "ended":
            return .ended((object["reason"] as? String).flatMap(VoiceCallEnd.init(rawValue:)) ?? .failed)
        default:
            return nil
        }
    }
}

public enum VoiceCallFrame: Sendable, Equatable {
    case mic(atMs: Int)
    case heard(VoiceHeard)
    case settled(throughMs: Int)
    case condition(VoiceGearCondition)
    case stopped(reply: Int, playedMs: Int)
    case played(reply: Int, playedMs: Int)
    case end

    public static let heardLetters = 4000

    public func encoded() throws -> String {
        let object: [String: Any]
        switch self {
        case let .mic(atMs):
            object = ["type": "mic", "at": atMs]
        case let .heard(heard):
            let text = String(String.UnicodeScalarView(heard.text.unicodeScalars.prefix(Self.heardLetters)))
            object = ["type": "heard", "from": heard.fromMs, "to": heard.toMs, "text": text, "final": heard.isFinal]
        case let .settled(throughMs):
            object = ["type": "settled", "through": throughMs]
        case let .condition(condition):
            object = ["type": "condition", "microphone": condition.microphone, "words": condition.words]
        case let .stopped(reply, playedMs):
            object = ["type": "stopped", "reply": reply, "playedMs": max(0, playedMs)]
        case let .played(reply, playedMs):
            object = ["type": "played", "reply": reply, "playedMs": max(0, playedMs)]
        case .end:
            object = ["type": "end"]
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
    }
}

public enum VoiceCallArrival: Sendable, Equatable {
    case news(VoiceCallNews)
    case sound(Data)
}

public protocol VoiceCallChannel: AnyObject, Sendable {
    func send(_ frame: VoiceCallFrame) async throws
    func send(sound: Data) async throws
    func receive() async throws -> VoiceCallArrival?
    func close()
}

public final class WebSocketVoiceCallChannel: VoiceCallChannel, @unchecked Sendable {
    private let task: URLSessionWebSocketTask
    private let pulse: SocketPulse

    public init(request: URLRequest, session: URLSession = .shared) {
        var upgraded = request
        if let url = request.url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            components.scheme = components.scheme == "http" ? "ws" : "wss"
            upgraded.url = components.url
        }
        task = session.webSocketTask(with: upgraded)
        task.resume()
        pulse = SocketPulse(task)
    }

    public func send(_ frame: VoiceCallFrame) async throws {
        try await task.send(.string(try frame.encoded()))
    }

    public func send(sound: Data) async throws {
        try await task.send(.data(sound))
    }

    public func receive() async throws -> VoiceCallArrival? {
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                if let response = task.response as? HTTPURLResponse, response.statusCode >= 400 {
                    throw DeviceAPIError.server(status: response.statusCode, code: nil)
                }
                if task.closeCode != .invalid { return nil }
                throw error
            }
            pulse.heard()
            switch message {
            case let .string(text):
                if let news = VoiceCallNews.decode(Data(text.utf8)) { return .news(news) }
            case let .data(data):
                return .sound(data)
            @unknown default:
                continue
            }
        }
    }

    public func close() {
        pulse.stop()
        task.cancel(with: .normalClosure, reason: nil)
    }
}

public struct VoiceUsage: Codable, Sendable, Equatable {
    public let spokenSeconds: Int
    public let leftSeconds: Int?
    public let usedMicros: Int
    public let creditMicros: Int
    public let usedUp: Bool
    public let resetsAt: String

    public init(spokenSeconds: Int, leftSeconds: Int?, usedMicros: Int, creditMicros: Int, usedUp: Bool, resetsAt: String) {
        self.spokenSeconds = spokenSeconds
        self.leftSeconds = leftSeconds
        self.usedMicros = usedMicros
        self.creditMicros = creditMicros
        self.usedUp = usedUp
        self.resetsAt = resetsAt
    }
}

extension DeviceAPI {
    public func voiceCall(threadId: String, callId: String) async throws -> VoiceCallChannel {
        let request = try await http.signedRequest(DeviceRequest(
            method: "GET",
            path: "threads/\(threadId)/voice",
            query: [URLQueryItem(name: "call", value: callId), URLQueryItem(name: "voice", value: "phone")]
        ))
        return WebSocketVoiceCallChannel(request: request)
    }

    public func voiceUsage() async throws -> VoiceUsage {
        let data = try await http.send(DeviceRequest(method: "GET", path: "voice/usage"))
        do {
            return try JSONDecoder().decode(VoiceUsage.self, from: data)
        } catch {
            throw DeviceAPIError.invalidResponse
        }
    }
}
