#if DEBUG
import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

@MainActor
enum ConnectionsDemo {
    static func store() -> ConnectionsStore {
        let day = "2026-12-20T02:00:00.000Z"
        return ConnectionsStore(connections: [
            AppConnection(name: "gmail", title: "Gmail", status: "connected", account: "demo@example.com", connectedAt: day, logo: logo(.red), access: OwnerAccess(reads: true, sends: true)),
            AppConnection(name: "github", title: "GitHub", status: "connected", account: nil, connectedAt: day, logo: logo(.indigo), access: OwnerAccess(reads: true, changes: true)),
            AppConnection(name: "app_0a1b2c3d4e5f", title: "Linear", status: "needs_reconnect", account: nil, connectedAt: day, added: true),
            AppConnection(name: "google_drive", title: "Google 云端硬盘", status: "disconnected", account: nil, connectedAt: nil, logo: logo(.green)),
        ])
    }

    static let client = AppClientRequest(
        name: "google_drive",
        redirectUri: "https://himawari.example/api/connections/v1/callback",
        setup: AppClientSetup(serverUrl: "https://drive.example/mcp", page: URL(string: "https://console.example/setup"))
    )

    static func agents() -> AgentsStore {
        let agents = try? JSONDecoder().decode([ConnectedAgent].self, from: Data("""
        [{"id":"conn-demo","name":"Claude Code","pushPolicy":"ask","status":"active","clientHost":"claude.ai","lastSeenAt":"2026-12-21T09:00:00.000Z",
          "createdAt":"2026-12-01T09:00:00.000Z","usage":{"reads":12,"memoryPushes":3,"ruleProposals":0}}]
        """.utf8))
        return AgentsStore(agents: agents, address: "https://himawari.example/api/mcp/v1")
    }

    static func gmail() -> GmailStore {
        GmailStore(overview: try? JSONDecoder().decode(GmailOverview.self, from: Data("""
        {"source":"gmail","connection":{"status":"connected","account":"demo@example.com","connectedAt":"2026-12-01T09:00:00.000Z"},
         "accounts":[{"key":"primary","account":"demo@example.com","status":"connected","isDefault":true,"connectedAt":"2026-12-01T09:00:00.000Z"}],
         "dailyLimitReached":false,"decisions":[{"checkedAt":"2026-12-22T02:00:00.000Z","verdict":"silent"}]}
        """.utf8)))
    }

    nonisolated static let withoutPicture = OutsideService.site("no-picture.example")

    static let serviceLogos: ServiceLogos = {
        ServiceLogos { service in
            guard service != withoutPicture else { return ServiceLogoAnswer(logo: nil, pending: false) }
            return await ServiceLogoAnswer(logo: ServicePicture(light: drawn(service, dark: false), dark: drawn(service, dark: true)), pending: false)
        }
    }()

    private static func drawn(_ service: OutsideService, dark: Bool) -> String {
        let name = switch service {
        case let .app(name), let .chatApp(name), let .site(name): name
        }
        let first = name.hasPrefix("www.") ? name.dropFirst(4) : name[...]
        let colors: [Color] = [.red, .indigo, .green, .orange, .teal, .pink, .brown, .purple]
        let color = colors[name.unicodeScalars.reduce(0) { $0 + Int($1.value) } % colors.count]
        let side = DesignTokens.Size.minTapTarget
        let picture = DemoPicture.png(
            Text(String(first.prefix(1)).uppercased())
                .font(.title.bold())
                .foregroundStyle(Color.hmOnText)
                .frame(width: side, height: side)
                .background(dark ? color : color.mix(with: Color.hmText, by: 0.2), in: RoundedRectangle(cornerRadius: DesignTokens.Handover.previewRadius, style: .continuous))
        )
        return "data:image/png;base64,\(picture.base64EncodedString())"
    }

    private static func logo(_ color: Color) -> AppConnection.Logo {
        let picture = DemoPicture.png(Circle().fill(color).frame(width: DesignTokens.Size.minTapTarget, height: DesignTokens.Size.minTapTarget))
        return AppConnection.Logo(light: "data:image/png;base64,\(picture.base64EncodedString())")
    }
}

extension ServiceLogos {
    public static var demo: ServiceLogos { ConnectionsDemo.serviceLogos }
}
#endif
