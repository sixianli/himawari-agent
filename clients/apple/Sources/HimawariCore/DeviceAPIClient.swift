import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct DeviceCredentials: Sendable {
    public let origin: URL
    public let deviceId: String
    public let deviceKey: DeviceKeySigner

    public init(origin: URL, deviceId: String, deviceKey: DeviceKeySigner) {
        self.origin = origin
        self.deviceId = deviceId
        self.deviceKey = deviceKey
    }
}

public enum DeviceAPIError: Error, Sendable, Equatable {
    case server(status: Int, code: String?, reason: String? = nil)
    case invalidResponse

    public var code: String? {
        if case let .server(_, code, _) = self { return code }
        return nil
    }

    public static let accountClosedCode = "DEVICE_ACCOUNT_CLOSED"
    public static let accountErasingCode = "DEVICE_ACCOUNT_ERASING"

    static func endsSignIn(_ code: String?) -> Bool { code == "DEVICE_REVOKED" || code == accountClosedCode }

    public var isRevoked: Bool { Self.endsSignIn(code) }
    public var isAccountClosed: Bool { code == Self.accountClosedCode }
    public var isPending: Bool { code == "DEVICE_PENDING" }
}

public struct DeviceRequest: Sendable {
    public let method: String
    public let path: String
    public let query: [URLQueryItem]
    public let body: Data?
    public let contentType: String?
    public let extraHeaders: [String: String]
    public let nonce: String?
    public let confirmSigner: DeviceKeySigner?
    public let confirmReason: String?
    public let idleTimeout: TimeInterval?

    public init(
        method: String,
        path: String,
        query: [URLQueryItem] = [],
        body: Data? = nil,
        contentType: String? = nil,
        extraHeaders: [String: String] = [:],
        nonce: String? = nil,
        confirmSigner: DeviceKeySigner? = nil,
        confirmReason: String? = nil,
        idleTimeout: TimeInterval? = nil
    ) {
        self.method = method
        self.path = path
        self.query = query
        self.body = body
        self.contentType = body == nil ? nil : (contentType ?? "application/json")
        self.extraHeaders = extraHeaders
        self.nonce = nonce
        self.confirmSigner = confirmSigner
        self.confirmReason = confirmReason
        self.idleTimeout = idleTimeout
    }
}

public final class DeviceHTTPClient: @unchecked Sendable {
    public static let prefix = "/api/device/v1/"

    private let lock = NSLock()
    private var currentExchange: HTTPExchange
    private var currentRound = 0
    private var credentials: DeviceCredentials?
    private var clockOffset: TimeInterval = 0
    private let now: @Sendable () -> Date

    public init(exchange: HTTPExchange = URLSessionExchange(), now: @escaping @Sendable () -> Date = Date.init) {
        currentExchange = exchange
        self.now = now
    }

    private var exchange: HTTPExchange {
        lock.withLock { currentExchange }
    }

    public var connectionRound: Int {
        lock.withLock { currentRound }
    }

    public func leaveConnections(of round: Int) {
        lock.withLock {
            guard round == currentRound else { return }
            currentRound += 1
            currentExchange = currentExchange.withNewConnections()
        }
    }

    public static let heardIdleTimeout: TimeInterval = 12
    static let heardTries = 3

    private func untilHeard(_ asked: URLRequest, waitsItsOwnTime: Bool = false, signedAgain: (() async throws -> URLRequest)? = nil) async throws -> HTTPExchangeResponse {
        var asking = asked
        var lost: URLError?
        for _ in 1..<Self.heardTries {
            if !waitsItsOwnTime { asking.timeoutInterval = Self.heardIdleTimeout }
            let round = connectionRound
            do {
                return try Self.told(try await exchange.send(asking), after: signedAgain == nil ? lost : nil)
            } catch let error as URLError where Self.mayHaveBeenLost(error) && !Task.isCancelled {
                leaveConnections(of: round)
                lost = error
                if let signedAgain { asking = try await signedAgain() }
            }
        }
        asking.timeoutInterval = asked.timeoutInterval
        return try Self.told(try await exchange.send(asking), after: signedAgain == nil ? lost : nil)
    }

    private static func told(_ response: HTTPExchangeResponse, after lost: URLError?) throws -> HTTPExchangeResponse {
        guard let lost, response.status == 401, answersCannotBeToldAgain.contains(errorCode(response.body) ?? "") else { return response }
        throw AnswerLost(error: lost)
    }

    private static let answersCannotBeToldAgain: Set<String> = ["DEVICE_NONCE_REPLAYED", "DEVICE_SIGNATURE_CLOCK_SKEW"]

    private struct AnswerLost: Error { let error: URLError }

    private func heard(_ request: DeviceRequest) async throws -> HTTPExchangeResponse {
        do {
            return try await untilHeard(
                try await signed(request),
                waitsItsOwnTime: request.idleTimeout != nil,
                signedAgain: request.method == "GET" ? { [self] in try await signed(request) } : nil
            )
        } catch let lost as AnswerLost {
            throw lost.error
        }
    }

    static func mayHaveBeenLost(_ error: URLError) -> Bool {
        switch error.code {
        case .timedOut, .networkConnectionLost, .cannotConnectToHost: true
        default: false
        }
    }

    public func use(_ credentials: DeviceCredentials?) {
        lock.withLock {
            self.credentials = credentials
            clockOffset = 0
        }
    }

    public var correctedNow: Date {
        lock.withLock { now().addingTimeInterval(clockOffset) }
    }

    public func learnClock(from body: Data) {
        guard let serverTime = Self.serverTime(body) else { return }
        lock.withLock { clockOffset = serverTime.timeIntervalSince(now()) }
    }

    public var currentCredentials: DeviceCredentials? {
        lock.withLock { credentials }
    }

    public func send(_ request: DeviceRequest) async throws -> Data {
        let response = try await perform(request, allowClockRetry: true)
        return response
    }

    public func signedRequest(_ request: DeviceRequest) async throws -> URLRequest {
        try await signed(request)
    }

    public static let streamErrorBodyLimit = 16 * 1024

    public func openStream(_ request: DeviceRequest) async throws -> AsyncThrowingStream<String, Error> {
        try await openStream(request, allowClockRetry: true)
    }

    private func openStream(_ request: DeviceRequest, allowClockRetry: Bool) async throws -> AsyncThrowingStream<String, Error> {
        let urlRequest = try await signed(request)
        let (status, chunks) = try await exchange.stream(urlRequest)
        if (200..<300).contains(status) { return chunks }
        var body = ""
        for try await chunk in chunks {
            body += chunk
            if body.utf8.count > Self.streamErrorBodyLimit { break }
        }
        let response = HTTPExchangeResponse(status: status, body: Data(body.utf8))
        if allowClockRetry, status == 401, let serverTime = Self.serverTime(response.body) {
            lock.withLock { clockOffset = serverTime.timeIntervalSince(now()) }
            return try await openStream(request, allowClockRetry: false)
        }
        _ = try Self.check(response)
        throw DeviceAPIError.server(status: status, code: nil)
    }

    public func openBytes(_ request: DeviceRequest) async throws -> HTTPByteResponse {
        try await openBytes(request, allowClockRetry: true)
    }

    private func openBytes(_ request: DeviceRequest, allowClockRetry: Bool) async throws -> HTTPByteResponse {
        let urlRequest = try await signed(request)
        let response = try await exchange.bytes(urlRequest)
        if (200..<300).contains(response.status) { return response }
        var body = Data()
        for try await chunk in response.chunks {
            body.append(chunk)
            if body.count > Self.streamErrorBodyLimit { break }
        }
        let failed = HTTPExchangeResponse(status: response.status, body: body)
        if allowClockRetry, response.status == 401, let serverTime = Self.serverTime(failed.body) {
            lock.withLock { clockOffset = serverTime.timeIntervalSince(now()) }
            return try await openBytes(request, allowClockRetry: false)
        }
        _ = try Self.check(failed)
        throw DeviceAPIError.server(status: response.status, code: nil)
    }

    public func unsigned(origin: URL, method: String, path: String, body: Data? = nil) async throws -> HTTPExchangeResponse {
        guard let url = Self.url(origin: origin, path: path, rawQuery: "") else { throw DeviceAPIError.invalidResponse }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            urlRequest.httpBody = body
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        guard method == "GET" || path.hasSuffix("/finish") else { return try await exchange.send(urlRequest) }
        return try await untilHeard(urlRequest)
    }

    public func upload(path: String, header: String, grant: String, body: Data, contentType: String) async throws -> Data {
        guard let credentials = currentCredentials else { throw DeviceAPIError.server(status: 401, code: "DEVICE_NOT_PAIRED") }
        guard path.hasPrefix(Self.prefix) else { throw DeviceAPIError.invalidResponse }
        guard let url = Self.url(origin: credentials.origin, path: String(path.dropFirst(Self.prefix.count)), rawQuery: "") else {
            throw DeviceAPIError.invalidResponse
        }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        urlRequest.httpBody = body
        urlRequest.setValue(contentType, forHTTPHeaderField: "Content-Type")
        urlRequest.setValue(grant, forHTTPHeaderField: header)
        return try Self.check(try await exchange.send(urlRequest))
    }

    private func perform(_ request: DeviceRequest, allowClockRetry: Bool) async throws -> Data {
        let response = try await heard(request)
        if allowClockRetry, response.status == 401, let serverTime = Self.serverTime(response.body) {
            lock.withLock { clockOffset = serverTime.timeIntervalSince(now()) }
            return try await perform(request, allowClockRetry: false)
        }
        return try Self.check(response)
    }

    private func signed(_ request: DeviceRequest) async throws -> URLRequest {
        let (credentials, offset) = lock.withLock { (self.credentials, clockOffset) }
        guard let credentials else { throw DeviceAPIError.server(status: 401, code: "DEVICE_NOT_PAIRED") }
        let rawQuery = Self.encode(request.query)
        guard let url = Self.url(origin: credentials.origin, path: request.path, rawQuery: rawQuery) else {
            throw DeviceAPIError.invalidResponse
        }
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw DeviceAPIError.invalidResponse
        }
        let target = DeviceRequestTarget(
            method: request.method,
            authority: Self.authority(credentials.origin),
            path: components.percentEncodedPath,
            rawQuery: rawQuery,
            body: request.body,
            contentType: request.contentType
        )
        let parameters = DeviceSignatureParameters(
            deviceId: credentials.deviceId,
            created: Int64((now().addingTimeInterval(offset)).timeIntervalSince1970.rounded(.down)),
            nonce: request.nonce ?? DeviceSignature.newNonce()
        )
        let headers = try await DeviceSignature.headers(
            target: target,
            parameters: parameters,
            signer: credentials.deviceKey,
            confirmSigner: request.confirmSigner,
            confirmReason: request.confirmReason
        )
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = target.method
        urlRequest.httpBody = target.body
        if let idleTimeout = request.idleTimeout { urlRequest.timeoutInterval = idleTimeout }
        for (name, value) in headers { urlRequest.setValue(value, forHTTPHeaderField: name) }
        for (name, value) in request.extraHeaders { urlRequest.setValue(value, forHTTPHeaderField: name) }
        return urlRequest
    }

    static func url(origin: URL, path: String, rawQuery: String) -> URL? {
        var text = origin.absoluteString
        while text.hasSuffix("/") { text.removeLast() }
        text += prefix + path
        if !rawQuery.isEmpty { text += "?" + rawQuery }
        return URL(string: text)
    }

    static func authority(_ origin: URL) -> String {
        let host = (origin.host ?? "").lowercased()
        if let port = origin.port { return "\(host):\(port)" }
        return host
    }

    static func encode(_ items: [URLQueryItem]) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return items.map { item in
            let name = item.name.addingPercentEncoding(withAllowedCharacters: allowed) ?? item.name
            let value = (item.value ?? "").addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
            return "\(name)=\(value)"
        }.joined(separator: "&")
    }

    private struct ErrorBody: Decodable {
        struct Inner: Decodable {
            let code: String
            let reasonCode: String?
            let reason: String?
            let serverTime: String?
        }
        let error: Inner
    }

    private struct BareErrorBody: Decodable {
        let code: String
        let refusal: String?
    }

    static func check(_ response: HTTPExchangeResponse) throws -> Data {
        if (200..<300).contains(response.status) { return response.body }
        let body = (try? JSONDecoder().decode(ErrorBody.self, from: response.body))?.error
        let bare = body == nil ? try? JSONDecoder().decode(BareErrorBody.self, from: response.body) : nil
        throw DeviceAPIError.server(status: response.status, code: body?.code ?? bare?.code, reason: body?.reason ?? body?.reasonCode ?? bare?.refusal)
    }

    private static func errorCode(_ body: Data) -> String? {
        (try? JSONDecoder().decode(ErrorBody.self, from: body))?.error.code ?? (try? JSONDecoder().decode(BareErrorBody.self, from: body))?.code
    }

    static func serverTime(_ body: Data) -> Date? {
        guard
            let parsed = try? JSONDecoder().decode(ErrorBody.self, from: body),
            parsed.error.code == "DEVICE_SIGNATURE_CLOCK_SKEW",
            let text = parsed.error.serverTime
        else { return nil }
        return Timestamp.parse(text)
    }
}
