import Foundation

public struct BrowserSignedInSite: Codable, Sendable, Equatable, Identifiable {
    public let host: String
    public let signedInAt: String

    public var id: String { host }

    public init(host: String, signedInAt: String) {
        self.host = host
        self.signedInAt = signedInAt
    }
}

public enum BrowserSignInField: String, Codable, CaseIterable, Sendable {
    case username
    case password
}

public enum BrowserSignInOutcome: Sendable, Equatable {
    case filled(pageURL: String?, fields: [String])
    case refused(code: String)
}

private struct BrowserSitesResponse: Decodable {
    let sites: [BrowserSignedInSite]
}

private struct BrowserSignInResponse: Decodable {
    struct Page: Decodable {
        let url: String
        let title: String
    }

    let page: Page?
    let filled: [String]
}

extension DeviceAPI {
    public func browserSignedInSites() async throws -> [BrowserSignedInSite] {
        try decode(BrowserSitesResponse.self, try await http.send(DeviceRequest(method: "GET", path: "browser/sites"))).sites
    }

    public func signOutBrowserSite(host: String) async throws -> [BrowserSignedInSite] {
        struct Body: Encodable { let host: String }
        let data = try await http.send(DeviceRequest(method: "POST", path: "browser/sites/sign-out", body: try JSONEncoder().encode(Body(host: host))))
        return try decode(BrowserSitesResponse.self, data).sites
    }

    public func browserSignIn(threadId: String, values: [BrowserSignInField: String]) async throws -> BrowserSignInOutcome {
        struct Body: Encodable {
            let threadId: String
            let values: [String: String]
        }
        let body = Body(threadId: threadId, values: Dictionary(uniqueKeysWithValues: values.map { ($0.key.rawValue, $0.value) }))
        do {
            let data = try await http.send(DeviceRequest(method: "POST", path: "browser/sign-in", body: try JSONEncoder().encode(body)))
            let response = try decode(BrowserSignInResponse.self, data)
            return .filled(pageURL: response.page?.url, fields: response.filled)
        } catch let DeviceAPIError.server(status, code, _, _) where status == 409 {
            return .refused(code: code ?? "BROWSER_SIGN_IN_REFUSED")
        }
    }
}
