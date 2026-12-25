import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum BrowserProfile: String, Codable, Sendable, Equatable {
    case owner
    case `public`
    case himawari
}

public struct BrowserLiveOpening: Identifiable, Equatable, Sendable {
    public let threadId: String
    public let runId: String?
    public let browser: BrowserProfile
    public let takeOver: Bool
    public let spot: String?
    public let card: String?
    public let waitsForBrowser: Bool

    public var id: String { "\(threadId)#\(browser.rawValue)" }

    public init(threadId: String, runId: String?, browser: BrowserProfile, takeOver: Bool, spot: String? = nil, card: String? = nil, waitsForBrowser: Bool = false) {
        self.threadId = threadId
        self.runId = runId
        self.browser = browser
        self.takeOver = takeOver
        self.spot = spot
        self.card = card
        self.waitsForBrowser = waitsForBrowser
    }
}

public enum BrowserLiveMode: String, Sendable, Equatable {
    case view
    case takeover
}

public struct BrowserLiveFrame: Sendable, Equatable {
    public let image: Data
    public let width: Int
    public let height: Int
    public let url: String
}

public struct BrowserLiveBox: Sendable, Equatable {
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    static func decode(_ value: Any?) -> BrowserLiveBox? {
        guard let object = value as? [String: Any] else { return nil }
        let numbers = ["x", "y", "width", "height"].map { (object[$0] as? NSNumber)?.doubleValue }
        guard let x = numbers[0], let y = numbers[1], let width = numbers[2], let height = numbers[3],
              [x, y, width, height].allSatisfy(\.isFinite), width > 0, height > 0
        else { return nil }
        return BrowserLiveBox(x: x, y: y, width: width, height: height)
    }
}

public enum BrowserLiveEvent: Sendable, Equatable {
    case ready(mode: BrowserLiveMode, url: String?)
    case frame(BrowserLiveFrame)
    case sight(BrowserSight)
    case spot(BrowserLiveBox)
    case focus(editable: Bool, box: BrowserLiveBox?)
    case control(mode: BrowserLiveMode, secondsLeft: Int?, reason: String?)
    case controlEnding(secondsLeft: Int)
    case ask(BrowserLiveAsk)
    case asked(id: String, failed: Bool)
    case refused(reason: String)
    case ended(reason: String)

    public static func decode(_ data: Data) -> BrowserLiveEvent? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = object["type"] as? String
        else { return nil }
        switch type {
        case "ready":
            guard let mode = (object["mode"] as? String).flatMap(BrowserLiveMode.init(rawValue:)) else { return nil }
            return .ready(mode: mode, url: (object["page"] as? [String: Any])?["url"] as? String)
        case "frame":
            guard let text = object["data"] as? String, let image = Data(base64Encoded: text),
                  let width = object["width"] as? Int, let height = object["height"] as? Int, width > 0, height > 0
            else { return nil }
            return .frame(BrowserLiveFrame(image: image, width: width, height: height, url: object["url"] as? String ?? ""))
        case "state":
            return BrowserSight.decode(object["state"]).map(BrowserLiveEvent.sight)
        case "control":
            guard let mode = (object["mode"] as? String).flatMap(BrowserLiveMode.init(rawValue:)) else { return nil }
            return .control(mode: mode, secondsLeft: object["secondsLeft"] as? Int, reason: object["reason"] as? String)
        case "spot":
            guard let box = BrowserLiveBox.decode(object["box"]) else { return nil }
            return .spot(box)
        case "focus":
            guard let editable = object["editable"] as? Bool else { return nil }
            return .focus(editable: editable, box: editable ? BrowserLiveBox.decode(object["box"]) : nil)
        case "notice":
            guard object["reason"] as? String == "control_ending", let seconds = object["secondsLeft"] as? Int else { return nil }
            return .controlEnding(secondsLeft: seconds)
        case "ask":
            return BrowserLiveAsk.decode(object).map(BrowserLiveEvent.ask)
        case "asked":
            guard let id = object["id"] as? String else { return nil }
            return .asked(id: id, failed: object["failed"] as? Bool ?? false)
        case "refused":
            return .refused(reason: object["reason"] as? String ?? "")
        case "end":
            return .ended(reason: object["reason"] as? String ?? "")
        default:
            return nil
        }
    }
}

public enum BrowserLiveKey: String, CaseIterable, Sendable {
    case enter = "Enter"
    case backspace = "Backspace"
    case tab = "Tab"
    case escape = "Escape"
    case arrowUp = "ArrowUp"
    case arrowDown = "ArrowDown"
    case arrowLeft = "ArrowLeft"
    case arrowRight = "ArrowRight"
}

public struct BrowserLiveSize: Sendable, Equatable {
    public static let range = 64...4096

    public let maxWidth: Int
    public let maxHeight: Int
    public let quality: Int

    public init(width: Double, height: Double, scale: Double, quality: Int) {
        maxWidth = Self.clamp(width * scale)
        maxHeight = Self.clamp(height * scale)
        self.quality = min(max(quality, 1), 100)
    }

    private static func clamp(_ value: Double) -> Int {
        guard value.isFinite else { return range.lowerBound }
        return min(max(Int(value.rounded()), range.lowerBound), range.upperBound)
    }
}

public struct OwnerScreen: Codable, Sendable, Equatable {
    public let width: Int
    public let height: Int
    public let scale: Double
    public let mobile: Bool

    public init(width: Double, height: Double, scale: Double, mobile: Bool) {
        self.width = Self.side(width)
        self.height = Self.side(height)
        self.scale = min(max(scale, 1), 5)
        self.mobile = mobile
    }

    private static func side(_ points: Double) -> Int {
        Int(min(max(points, 200), 4096).rounded(.down))
    }
}

public enum BrowserLivePress: String, Sendable, Equatable {
    case down
    case move
    case up
}

public enum BrowserLiveCommand: Sendable, Equatable {
    case ack
    case openAgain
    case control(BrowserLiveMode)
    case shape(OwnerScreen, desk: Bool)
    case takeOver(spot: String)
    case tap(x: Double, y: Double)
    case press(BrowserLivePress, x: Double, y: Double)
    case scroll(x: Double, y: Double, dx: Double, dy: Double)
    case text(String)
    case key(BrowserLiveKey)
    case frame(BrowserLiveSize)
    case answer(id: String, value: String?)
    case file(id: String, index: Int, name: String, offset: Int, data: Data)

    public static let textLimit = 4096

    public func encoded() throws -> Data {
        let object: [String: Any]
        switch self {
        case .ack:
            object = ["type": "ack"]
        case .openAgain:
            object = ["type": "again"]
        case let .control(mode):
            object = mode == .takeover ? ["type": "control", "mode": mode.rawValue, "asks": true] : ["type": "control", "mode": mode.rawValue]
        case let .shape(screen, desk):
            object = ["type": "shape", "desk": desk, "screen": ["width": screen.width, "height": screen.height, "scale": screen.scale, "mobile": screen.mobile]]
        case let .takeOver(spot):
            object = ["type": "control", "mode": BrowserLiveMode.takeover.rawValue, "spot": spot, "asks": true]
        case let .tap(x, y):
            object = ["type": "tap", "x": Self.share(x), "y": Self.share(y)]
        case let .press(phase, x, y):
            object = ["type": "press", "phase": phase.rawValue, "x": Self.share(x), "y": Self.share(y)]
        case let .scroll(x, y, dx, dy):
            object = ["type": "scroll", "x": Self.share(x), "y": Self.share(y), "dx": Self.shift(dx), "dy": Self.shift(dy)]
        case let .text(text):
            object = ["type": "text", "text": String(text.prefix(Self.textLimit))]
        case let .key(key):
            object = ["type": "key", "key": key.rawValue]
        case let .frame(size):
            object = ["type": "frame", "maxWidth": size.maxWidth, "maxHeight": size.maxHeight, "quality": size.quality]
        case let .answer(id, value):
            object = ["type": "answer", "id": id, "value": value ?? NSNull()]
        case let .file(id, index, name, offset, data):
            object = ["type": "file", "id": id, "file": index, "name": name, "offset": offset, "data": data.base64EncodedString()]
        }
        return try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    static func share(_ value: Double) -> Double {
        value.isFinite ? min(max(value, 0), 1) : 0
    }

    static func shift(_ value: Double) -> Double {
        value.isFinite ? min(max(value, -10), 10) : 0
    }
}

public protocol BrowserLiveChannel: AnyObject, Sendable {
    func send(_ command: BrowserLiveCommand) async throws
    func receive() async throws -> BrowserLiveEvent?
    func close()
}

public final class WebSocketBrowserLiveChannel: BrowserLiveChannel, @unchecked Sendable {
    private let task: URLSessionWebSocketTask

    public init(request: URLRequest, session: URLSession = .shared) {
        var upgraded = request
        if let url = request.url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            components.scheme = components.scheme == "http" ? "ws" : "wss"
            upgraded.url = components.url
        }
        task = session.webSocketTask(with: upgraded)
        task.maximumMessageSize = 16 * 1024 * 1024
        task.resume()
    }

    public func send(_ command: BrowserLiveCommand) async throws {
        let data = try command.encoded()
        try await task.send(.string(String(decoding: data, as: UTF8.self)))
    }

    public func receive() async throws -> BrowserLiveEvent? {
        while true {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                if task.closeCode != .invalid { return nil }
                if let response = task.response as? HTTPURLResponse, response.statusCode >= 400 {
                    throw DeviceAPIError.server(status: response.statusCode, code: nil)
                }
                throw error
            }
            switch message {
            case let .string(text):
                if let event = BrowserLiveEvent.decode(Data(text.utf8)) { return event }
            case let .data(data):
                if let event = BrowserLiveEvent.decode(data) { return event }
            @unknown default:
                continue
            }
        }
    }

    public func close() {
        task.cancel(with: .normalClosure, reason: nil)
    }
}

extension DeviceAPI {
    public func browserLive(_ opening: BrowserLiveOpening, size: BrowserLiveSize) async throws -> BrowserLiveChannel {
        WebSocketBrowserLiveChannel(request: try await http.signedRequest(Self.browserLiveRequest(opening, size: size)))
    }

    static func browserLiveRequest(_ opening: BrowserLiveOpening, size: BrowserLiveSize) -> DeviceRequest {
        let query = [
            URLQueryItem(name: "browser", value: opening.browser.rawValue),
            opening.card.map { URLQueryItem(name: "card", value: $0) },
            URLQueryItem(name: "maxHeight", value: String(size.maxHeight)),
            URLQueryItem(name: "maxWidth", value: String(size.maxWidth)),
            URLQueryItem(name: "quality", value: String(size.quality)),
        ]
        return DeviceRequest(method: "GET", path: "threads/\(opening.threadId)/browser/live", query: query.compactMap { $0 })
    }
}
