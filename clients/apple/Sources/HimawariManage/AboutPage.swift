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

    static func serviceLine(_ phase: ServerStatusStore.Phase) -> String {
        switch phase {
        case .loading: "-"
        case .loaded(let status): ServerStatusReport(status).summary.level == .good ? M.aboutServiceNormal : M.aboutServiceTrouble
        case .failed(let failure): M.statusFailureTitle(failure)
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
                    DetailFact(M.aboutService, Self.serviceLine(status.phase))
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
        .task { await status?.load() }
    }
}
