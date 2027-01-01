import Foundation

public struct AppClientSetup: Hashable, Sendable {
    public let serverUrl: String
    public let page: URL?

    public init(serverUrl: String, page: URL?) {
        self.serverUrl = serverUrl
        self.page = page
    }
}

public enum ConnectionOutcome: Equatable, Sendable {
    case connected
    case denied
    case expired
    case refused
    case exchangeFailed
    case serverRejected
    case unreachable
    case unheard
    case failed
    case cancelled
    case clientRequired(redirectUri: String, setup: AppClientSetup? = nil)
}

enum ConnectionAuthorization {
    static let startPath = "connections/authorization"
    static let completePath = "connections/authorization/complete"

    @MainActor
    static func run(
        gateway: ManageGateway,
        connection: String,
        callbackScheme: String,
        callbackHost: String,
        signIn: @MainActor (URL, String) async throws -> URL?
    ) async -> ConnectionOutcome {
        struct Started: Decodable {
            let kind: String
            let authorizationUrl: String?
            let redirectUri: String?
            let serverUrl: String?
            let setupUrl: String?
        }
        struct Finished: Decodable {
            let outcome: String
        }
        do {
            let startedData = try await gateway.post(startPath, body: ["connection": .string(connection), "callbackScheme": .string(callbackScheme)])
            let started = try JSONDecoder().decode(Started.self, from: startedData)
            if started.kind == "client_required", let redirectUri = started.redirectUri {
                return .clientRequired(
                    redirectUri: redirectUri,
                    setup: started.serverUrl.map { AppClientSetup(serverUrl: $0, page: started.setupUrl.flatMap(URL.init(string:))) }
                )
            }
            guard started.kind == "browser", let page = started.authorizationUrl.flatMap(URL.init(string:)) else { return .failed }
            guard let returned = try await signIn(page, callbackScheme) else { return .cancelled }
            guard let state = state(in: returned, scheme: callbackScheme, host: callbackHost) else { return .failed }
            let finishedData: Data
            do {
                finishedData = try await gateway.post(completePath, body: ["state": .string(state)])
            } catch is URLError {
                return .unheard
            }
            switch try JSONDecoder().decode(Finished.self, from: finishedData).outcome {
            case "connected": return .connected
            case "denied": return .denied
            case "expired": return .expired
            case "refused": return .refused
            case "exchange_failed": return .exchangeFailed
            default: return .failed
            }
        } catch is CancellationError {
            return .cancelled
        } catch ManageGatewayError.rejected {
            return .serverRejected
        } catch is URLError {
            return .unreachable
        } catch {
            return .failed
        }
    }

    static func state(in url: URL, scheme: String, host: String) -> String? {
        guard url.scheme?.lowercased() == scheme, url.host() == host,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        return items.first { $0.name == "state" }?.value.flatMap { $0.isEmpty ? nil : $0 }
    }
}
