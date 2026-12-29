import HimawariCore
import HimawariDesign
import SwiftUI

struct AboutPage: View {
    let server: String?
    var status: ServerStatusStore? = nil
    var handover: AnyView? = nil

    static var versionLine: String? {
        let info = Bundle.main.infoDictionary
        guard let version = info?["CFBundleShortVersionString"] as? String else { return nil }
        guard let build = info?["CFBundleVersion"] as? String else { return version }
        return "\(version) (\(build))"
    }

    static func service(_ phase: ServerStatusStore.Phase) -> ServerStatusReport.Service {
        switch phase {
        case .loading: ServerStatusReport.Service(value: "-", why: nil)
        case .loaded(let status): ServerStatusReport(status).service
        case .failed(let failure): ServerStatusReport.Service(value: M.statusFailureTitle(failure), why: nil)
        }
    }

    var body: some View {
        GroupedPage(M.aboutTitle) {
            Section {
                DetailFact(M.aboutVersion, Self.versionLine ?? "-")
                if !Changelog.bundled().isEmpty {
                    NavigationLink(value: HerPage.Page.changelog) {
                        HerLinkLabel(title: M.changelogTitle)
                    }
                }
                if server == nil {
                    DetailFact(M.aboutServer, M.aboutNotConnected)
                } else if let status {
                    NavigationLink(value: HerPage.Page.serverStatus) {
                        AboutServiceLabel(service: Self.service(status.phase))
                    }
                    .accessibilityIdentifier("about-service")
                }
            }
            if let handover {
                Section {
                    handover
                } header: {
                    Text(M.handItOver).foregroundStyle(Color.hmMuted)
                }
            }
            Section {
                NavigationLink(value: HerPage.Page.licenses) {
                    HerLinkLabel(title: M.aboutLicenses)
                }
            }
        }
        .task { await status?.keepFresh() }
    }
}

struct AboutServiceLabel: View {
    let service: ServerStatusReport.Service

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HerLinkLabel(title: M.aboutService, value: service.value)
            if let why = service.why {
                Text(why).font(.subheadline).foregroundStyle(Color.hmMuted)
            }
        }
        .contentShape(Rectangle())
    }
}
