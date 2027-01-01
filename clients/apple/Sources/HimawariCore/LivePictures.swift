import Foundation

public struct PictureLine: Codable, Sendable, Equatable {
    public let text: String
    public let x: Int
    public let y: Int
    public let width: Int
    public let height: Int

    public init(text: String, x: Int, y: Int, width: Int, height: Int) {
        self.text = text
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct PictureArea: Codable, Sendable, Equatable {
    public let x: Int
    public let y: Int
    public let width: Int
    public let height: Int

    public init(x: Int, y: Int, width: Int, height: Int) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public enum PictureSide: String, Sendable, Equatable {
    case up
    case down
    case left
    case right
}

public struct PictureGlimpse: Sendable, Equatable {
    public static let side = 32
    private static let differs = 10

    private let shades: [UInt8]

    public init?(shades: [UInt8]) {
        guard shades.count == Self.side * Self.side else { return nil }
        self.shades = shades
    }

    public func looksDifferent(from other: PictureGlimpse) -> Bool {
        let brighter = average - other.average
        return zip(shades, other.shades).contains { abs(Int($0) - Int($1) - brighter) > Self.differs }
    }

    private var average: Int {
        shades.reduce(0) { $0 + Int($1) } / shades.count
    }
}

public protocol LivePicture: Sendable {
    var takenAt: Date { get }
    var width: Int { get }
    var height: Int { get }
    var scale: Double { get }
    var up: PictureSide { get }
    var glimpse: PictureGlimpse { get }
    var source: SightSource { get }
    func readWords() async throws -> [PictureLine]
    func jpeg(covering areas: [PictureArea]) throws -> Data
}

extension LivePicture {
    public var source: SightSource { .camera }
}

public struct ScreenPicture: LivePicture {
    public let takenAt: Date
    public let source = SightSource.screen
    private let drawn: any LivePicture

    public init(_ drawn: any LivePicture, seenAt: Date) {
        self.drawn = drawn
        takenAt = seenAt
    }

    public var width: Int { drawn.width }
    public var height: Int { drawn.height }
    public var scale: Double { drawn.scale }
    public var up: PictureSide { drawn.up }
    public var glimpse: PictureGlimpse { drawn.glimpse }

    public func readWords() async throws -> [PictureLine] { try await drawn.readWords() }
    public func jpeg(covering areas: [PictureArea]) throws -> Data { try drawn.jpeg(covering: areas) }
}

public struct LivePictureLabel: Sendable, Equatable {
    public let callId: String
    public let takenAt: Date
    public let width: Int
    public let height: Int
    public let scale: Double
    public let up: PictureSide
    public let source: SightSource
    public let covered: [PictureArea]

    public init(callId: String, picture: LivePicture, covered: [PictureArea]) {
        self.callId = callId
        takenAt = picture.takenAt
        width = picture.width
        height = picture.height
        scale = picture.scale
        up = picture.up
        source = picture.source
        self.covered = covered
    }

    private static let scaleParts = 1_000_000

    static func milliseconds(_ moment: Date) -> Int { Int((moment.timeIntervalSince1970 * 1000).rounded()) }

    var query: [URLQueryItem] {
        let parts = min(Self.scaleParts, max(1, Int((scale * Double(Self.scaleParts)).rounded())))
        let digits = String(parts)
        let shrunk = "0." + String(repeating: "0", count: max(0, 6 - digits.count)) + digits
        return [
            URLQueryItem(name: "call", value: callId),
            URLQueryItem(name: "at", value: String(Self.milliseconds(takenAt))),
            URLQueryItem(name: "width", value: String(width)),
            URLQueryItem(name: "height", value: String(height)),
            URLQueryItem(name: "scale", value: parts == Self.scaleParts ? "1" : shrunk),
            URLQueryItem(name: "up", value: up.rawValue),
            URLQueryItem(name: "covered", value: covered.map { "\($0.x),\($0.y),\($0.width),\($0.height)" }.joined(separator: ";")),
        ] + (source == .screen ? [URLQueryItem(name: "shows", value: "screen")] : [])
    }
}

public protocol LivePictureServer: Sendable {
    func secrets(in lines: [PictureLine], of picture: LivePicture, callId: String) async throws -> [PictureArea]
    func show(_ jpeg: Data, label: LivePictureLabel) async throws
}

public enum PictureViewState: String, Sendable, Equatable {
    case opened
    case firstTime = "first_time"
    case unchanged
    case closed
}

public struct LivePicturePace: Sendable, Equatable {
    public var betweenSeconds: TimeInterval
    public var afterTroubleSeconds: TimeInterval

    public init(betweenSeconds: TimeInterval = 1, afterTroubleSeconds: TimeInterval = 3) {
        self.betweenSeconds = betweenSeconds
        self.afterTroubleSeconds = afterTroubleSeconds
    }
}

public actor LivePictureSender {
    public enum News: Sendable, Equatable {
        case seen(covered: Int)
        case trouble
        case refused
    }

    public nonisolated let news: AsyncStream<News>

    private let callId: String
    private let server: LivePictureServer
    private let tell: @Sendable (PictureViewState) async -> Void
    private let pace: LivePicturePace
    private let now: @Sendable () -> Date
    private let pause: @Sendable (TimeInterval) async -> Void
    private let publish: AsyncStream<News>.Continuation
    private var newest: LivePicture?
    private var seen: PictureGlimpse?
    private var notBefore = Date.distantPast
    private var working: Task<Void, Never>?
    private var stopped = false

    public init(
        callId: String,
        server: LivePictureServer,
        tell: @escaping @Sendable (PictureViewState) async -> Void,
        pace: LivePicturePace = LivePicturePace(),
        now: @escaping @Sendable () -> Date = { Date() },
        pause: @escaping @Sendable (TimeInterval) async -> Void = { seconds in try? await Task.sleep(for: .seconds(seconds)) }
    ) {
        self.callId = callId
        self.server = server
        self.tell = tell
        self.pace = pace
        self.now = now
        self.pause = pause
        (news, publish) = AsyncStream.makeStream(of: News.self)
    }

    public func offer(_ picture: LivePicture) {
        guard !stopped else { return }
        newest = picture
        if working == nil { working = Task { await work() } }
    }

    public func stop() async {
        guard !stopped else { return }
        end()
        await tell(.closed)
        guard working != nil else { return }
        await settled()
        await tell(.closed)
    }

    func abandon() {
        guard !stopped else { return }
        end()
    }

    func settled() async {
        await working?.value
    }

    private func end() {
        stopped = true
        newest = nil
        seen = nil
        working?.cancel()
        publish.finish()
    }

    private func work() async {
        while !stopped, newest != nil {
            let early = notBefore.timeIntervalSince(now())
            if early > 0 { await pause(early) }
            guard !stopped, let picture = newest else { break }
            newest = nil
            await handle(picture)
        }
        working = nil
    }

    private func handle(_ picture: LivePicture) async {
        notBefore = now().addingTimeInterval(pace.betweenSeconds)
        if let seen, !picture.glimpse.looksDifferent(from: seen) {
            await tell(.unchanged)
            return
        }
        do {
            let lines = try await picture.readWords()
            guard !stopped else { return }
            let covered = lines.isEmpty ? [] : try await server.secrets(in: lines, of: picture, callId: callId)
            guard !stopped else { return }
            let jpeg = try picture.jpeg(covering: covered)
            try await server.show(jpeg, label: LivePictureLabel(callId: callId, picture: picture, covered: covered))
            guard !stopped else { return }
            seen = picture.glimpse
            publish.yield(.seen(covered: covered.count))
        } catch {
            guard !stopped else { return }
            if case let DeviceAPIError.server(status, _, _) = error, status == 409 || status == 503 {
                publish.yield(.refused)
                end()
                return
            }
            seen = nil
            notBefore = now().addingTimeInterval(pace.afterTroubleSeconds)
            publish.yield(.trouble)
        }
    }
}

extension DeviceAPI: LivePictureServer {
    private struct ShownIn: Encodable {
        let call: String
        let at: Int
    }

    private struct Words: Encodable {
        let width: Int
        let height: Int
        let lines: [PictureLine]
        var shownIn: ShownIn?
    }

    private struct Covered: Decodable {
        let covered: [PictureArea]
    }

    private static let pictureSeconds: TimeInterval = 8
    static let lettersInOneLine = 2_000

    static func plain(_ lines: [PictureLine]) -> [PictureLine] {
        lines.flatMap { line in
            let letters = line.text.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : $0 }
            return stride(from: 0, to: letters.count, by: lettersInOneLine).map { start in
                let piece = letters[start ..< min(letters.count, start + lettersInOneLine)]
                return PictureLine(text: String(String.UnicodeScalarView(piece)), x: line.x, y: line.y, width: line.width, height: line.height)
            }
        }
    }

    public func secrets(in lines: [PictureLine], width: Int, height: Int) async throws -> [PictureArea] {
        try await covered(Words(width: width, height: height, lines: Self.plain(lines)))
    }

    public func secrets(in lines: [PictureLine], of picture: LivePicture, callId: String) async throws -> [PictureArea] {
        let shownIn = ShownIn(call: callId, at: LivePictureLabel.milliseconds(picture.takenAt))
        return try await covered(Words(width: picture.width, height: picture.height, lines: Self.plain(lines), shownIn: shownIn))
    }

    private func covered(_ words: Words) async throws -> [PictureArea] {
        let body = try JSONEncoder().encode(words)
        let data = try await http.send(DeviceRequest(method: "POST", path: "voice/pictures/words", body: body, idleTimeout: Self.pictureSeconds))
        do {
            return try JSONDecoder().decode(Covered.self, from: data).covered
        } catch {
            throw DeviceAPIError.invalidResponse
        }
    }

    public func show(_ jpeg: Data, label: LivePictureLabel) async throws {
        _ = try await http.send(DeviceRequest(
            method: "POST",
            path: "voice/pictures",
            query: label.query,
            body: jpeg,
            contentType: "image/jpeg",
            idleTimeout: Self.pictureSeconds
        ))
    }
}
