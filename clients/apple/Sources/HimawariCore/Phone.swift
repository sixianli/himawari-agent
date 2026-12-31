import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private struct PhoneEnvelope<Payload: Decodable>: Decodable {
    let payload: Payload
}

private func phoneDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
    return decoder
}

func phonePayload<Payload: Decodable>(_ data: Data) throws -> Payload {
    try phoneDecoder().decode(PhoneEnvelope<Payload>.self, from: data).payload
}

public struct HimawariPhone: Decodable, Sendable, Equatable {
    public struct OnAir: Decodable, Sendable, Equatable, Identifiable {
        public let callId: String
        public let shop: String
        public var id: String { callId }

        public init(callId: String, shop: String) {
            self.callId = callId
            self.shop = shop
        }
    }

    public struct ShopRefusingAi: Decodable, Sendable, Equatable, Identifiable {
        public let number: String
        public let shownNumber: String
        public let shop: String
        public let refusedAt: Date
        public var id: String { number }

        public init(number: String, shownNumber: String, shop: String, refusedAt: Date) {
            self.number = number
            self.shownNumber = shownNumber
            self.shop = shop
            self.refusedAt = refusedAt
        }
    }

    public let number: String
    public var paused: Bool
    public let spentYen: Int
    public let heldYen: Int
    public var mostYenAMonth: Int
    public let onAir: [OnAir]
    public var shopsRefusingAi: [ShopRefusingAi]

    public init(number: String, paused: Bool, spentYen: Int, heldYen: Int, mostYenAMonth: Int, onAir: [OnAir] = [], shopsRefusingAi: [ShopRefusingAi] = []) {
        self.number = number
        self.paused = paused
        self.spentYen = spentYen
        self.heldYen = heldYen
        self.mostYenAMonth = mostYenAMonth
        self.onAir = onAir
        self.shopsRefusingAi = shopsRefusingAi
    }

    public static func decode(_ data: Data) throws -> HimawariPhone { try phonePayload(data) }
}

public enum PhoneCallResult: String, Decodable, Sendable {
    case booked
    case unconfirmed
    case askOwner = "ask_owner"
    case takesNoAi = "takes_no_ai"
    case nothingAgreed = "nothing_agreed"
    case ownerTookOver = "owner_took_over"
    case hungUp = "hung_up"
    case busy
    case noAnswer = "no_answer"
    case refused
    case failed
    case notReady = "not_ready"
    case voiceUsedUp = "voice_used_up"
    case calledOff = "called_off"
    case interrupted
    case phoneOff = "phone_off"
    case tooLate = "too_late"
    case leftMessage = "left_message"
    case noMessage = "no_message"
    case notWritten = "not_written"
    case unknown

    public init(from decoder: Decoder) throws {
        self = PhoneCallResult(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
}

public struct PhoneCall: Decodable, Sendable, Equatable, Identifiable {
    public enum Direction: String, Decodable, Sendable {
        case placed
        case received
    }

    public enum State: String, Decodable, Sendable {
        case waiting
        case calling
        case over
    }

    public let callId: String
    public let direction: Direction
    public let shop: String?
    public let number: String?
    public let state: State
    public let at: Date
    public let result: PhoneCallResult?
    public let yen: Int
    public var id: String { callId }

    public init(callId: String, direction: Direction = .placed, shop: String?, number: String? = nil, state: State = .over, at: Date, result: PhoneCallResult? = nil, yen: Int = 0) {
        self.callId = callId
        self.direction = direction
        self.shop = shop
        self.number = number
        self.state = state
        self.at = at
        self.result = result
        self.yen = yen
    }
}

public struct PhoneCalls: Decodable, Sendable, Equatable {
    public let calls: [PhoneCall]
    public let more: String?

    public init(calls: [PhoneCall], more: String?) {
        self.calls = calls
        self.more = more
    }

    public static func decode(_ data: Data) throws -> PhoneCalls { try phonePayload(data) }
}

public struct PhoneTurn: Decodable, Sendable, Equatable {
    public enum Speaker: String, Decodable, Sendable {
        case shop
        case himawari
        case ownerNote = "owner_note"
    }

    public let speaker: Speaker
    public let words: String
    public let meaning: String?

    public init(speaker: Speaker, words: String, meaning: String? = nil) {
        self.speaker = speaker
        self.words = words
        self.meaning = meaning
    }
}

public struct PhoneOffer: Decodable, Sendable, Equatable {
    public let date: String
    public let time: String
    public let people: Int
    public let yenPerPerson: Int?
    public let otherTerms: String?

    public init(date: String, time: String, people: Int, yenPerPerson: Int? = nil, otherTerms: String? = nil) {
        self.date = date
        self.time = time
        self.people = people
        self.yenPerPerson = yenPerPerson
        self.otherTerms = otherTerms
    }
}

public struct PhoneCallRecord: Decodable, Sendable, Equatable {
    public struct Told: Decodable, Sendable, Equatable {
        public let what: String
        public let value: String

        public init(what: String, value: String) {
            self.what = what
            self.value = value
        }
    }

    public struct Attempt: Decodable, Sendable, Equatable {
        public let at: Date
        public let talkedForSeconds: Int
        public let result: PhoneCallResult
        public let agreed: PhoneOffer?
        public let said: [PhoneTurn]

        public init(at: Date, talkedForSeconds: Int, result: PhoneCallResult, agreed: PhoneOffer? = nil, said: [PhoneTurn] = []) {
            self.at = at
            self.talkedForSeconds = talkedForSeconds
            self.result = result
            self.agreed = agreed
            self.said = said
        }
    }

    public struct Asked: Decodable, Sendable, Equatable {
        public let purpose: String
        public let bookingName: String
        public let callbackNumber: String
        public let alsoTell: [Told]

        public init(purpose: String, bookingName: String, callbackNumber: String, alsoTell: [Told] = []) {
            self.purpose = purpose
            self.bookingName = bookingName
            self.callbackNumber = callbackNumber
            self.alsoTell = alsoTell
        }
    }

    public let call: PhoneCall
    public let asked: Asked?
    public let tries: [Attempt]

    private enum CodingKeys: String, CodingKey {
        case asked, tries
    }

    public init(from decoder: Decoder) throws {
        call = try PhoneCall(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        asked = try values.decodeIfPresent(Asked.self, forKey: .asked)
        tries = try values.decode([Attempt].self, forKey: .tries)
    }

    public init(call: PhoneCall, asked: Asked? = nil, tries: [Attempt]) {
        self.call = call
        self.asked = asked
        self.tries = tries
    }

    public static func decode(_ data: Data) throws -> PhoneCallRecord { try phonePayload(data) }
}

public struct PhoneLiveCall: Decodable, Sendable, Equatable {
    public enum Stage: String, Decodable, Sendable {
        case gettingReady = "getting_ready"
        case dialing
        case ringing
        case talking
    }

    public enum OwnerOnLine: String, Decodable, Sendable {
        case no
        case coming
        case yes
    }

    public struct Question: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        public let answerBy: Date
        public let offer: PhoneOffer

        public init(id: String, answerBy: Date, offer: PhoneOffer) {
            self.id = id
            self.answerBy = answerBy
            self.offer = offer
        }
    }

    public let callId: String
    public let shop: String
    public let stage: Stage
    public let talkingSince: Date?
    public let said: [PhoneTurn]
    public let question: Question?
    public let ownerOnLine: OwnerOnLine

    public init(callId: String, shop: String, stage: Stage = .talking, talkingSince: Date? = nil, said: [PhoneTurn] = [], question: Question? = nil, ownerOnLine: OwnerOnLine = .no) {
        self.callId = callId
        self.shop = shop
        self.stage = stage
        self.talkingSince = talkingSince
        self.said = said
        self.question = question
        self.ownerOnLine = ownerOnLine
    }
}

public struct PhoneCallOpening: Identifiable, Equatable, Sendable {
    public let callId: String
    public let shop: String
    public var id: String { callId }

    public init(callId: String, shop: String) {
        self.callId = callId
        self.shop = shop
    }
}

public enum PhoneLiveEvent: Sendable, Equatable {
    public enum Voice: UInt8, Sendable {
        case shop = 0
        case himawari = 1
    }

    case call(PhoneLiveCall?)
    case sound(Voice, Data)
    case hush

    private struct Message: Decodable {
        let type: String
        let call: PhoneLiveCall?
    }

    public static func decode(text: String) -> PhoneLiveEvent? {
        guard let message = try? phoneDecoder().decode(Message.self, from: Data(text.utf8)) else { return nil }
        switch message.type {
        case "call": return .call(message.call)
        case "hush": return .hush
        default: return nil
        }
    }

    public static func decode(sound: Data) -> PhoneLiveEvent? {
        guard let first = sound.first, let voice = Voice(rawValue: first), sound.count > 1, sound.count % 2 == 1 else { return nil }
        return .sound(voice, Data(sound.dropFirst()))
    }
}

public enum PhoneLiveCommand: Sendable, Equatable {
    case listen(Bool)
    case write(String)
    case takeOver(Bool)

    public static let noteLimit = 300

    public func encoded() throws -> String {
        let object: [String: Any] = switch self {
        case let .listen(on): ["type": "listen", "on": on]
        case let .write(note): ["type": "write", "note": String(note.prefix(Self.noteLimit))]
        case let .takeOver(on): ["type": "take_over", "on": on]
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
    }
}

public protocol PhoneLiveChannel: AnyObject, Sendable {
    func send(_ command: PhoneLiveCommand) async throws
    func send(voice: Data) async throws
    func receive() async throws -> PhoneLiveEvent?
    func close()
}

public final class WebSocketPhoneLiveChannel: PhoneLiveChannel, @unchecked Sendable {
    private let task: URLSessionWebSocketTask

    public init(request: URLRequest, session: URLSession = .shared) {
        task = session.webSocketTask(with: request.upgradedToWebSocket())
        task.maximumMessageSize = 4 * 1024 * 1024
        task.resume()
    }

    public func send(_ command: PhoneLiveCommand) async throws {
        try await task.send(.string(try command.encoded()))
    }

    public func send(voice: Data) async throws {
        try await task.send(.data(voice))
    }

    public func receive() async throws -> PhoneLiveEvent? {
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                if let response = task.response as? HTTPURLResponse, response.statusCode >= 400 {
                    throw DeviceAPIError.server(status: response.statusCode, code: nil)
                }
                throw error
            }
            switch message {
            case let .string(text):
                if let event = PhoneLiveEvent.decode(text: text) { return event }
            case let .data(data):
                if let event = PhoneLiveEvent.decode(sound: data) { return event }
            @unknown default:
                continue
            }
        }
    }

    public func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }
}

extension URLRequest {
    func upgradedToWebSocket() -> URLRequest {
        guard let url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return self }
        components.scheme = components.scheme == "http" ? "ws" : "wss"
        var upgraded = self
        upgraded.url = components.url
        return upgraded
    }
}

extension DeviceAPI {
    public func phoneCallLive(callId: String) async throws -> PhoneLiveChannel {
        WebSocketPhoneLiveChannel(request: try await http.signedRequest(DeviceRequest(method: "GET", path: "phone/calls/\(callId)/live")))
    }
}
