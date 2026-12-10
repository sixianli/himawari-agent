import HimawariCore
import HimawariDesign
import SwiftUI

struct AboutPage: View {
    let server: String?
    var status: ServerStatusStore? = nil
    var openChangelog: (() -> Void)? = nil
    let back: () -> Void
    @Environment(\.openURL) private var openURL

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
        SettingsPage(title: M.aboutTitle) {
            SettingsGroup(label: nil) {
                SettingsRow(icon: nil, title: M.aboutVersion, value: Self.versionLine ?? "-")
                SettingsRow(icon: nil, title: M.aboutServer, detail: server ?? M.aboutNotConnected)
                if server != nil, let status {
                    SettingsRow(icon: nil, title: M.aboutService, value: Self.serviceLine(status.phase))
                }
            }
            if let openChangelog, !Changelog.bundled().isEmpty {
                SettingsGroup(label: nil) {
                    Button(action: openChangelog) {
                        SettingsRow(icon: nil, title: M.changelogTitle, chevron: true)
                    }
                    .buttonStyle(.pressable)
                }
            }
            SettingsGroup(label: M.aboutLicenses) {
                ForEach(Array(ThirdPartyLicenses.all.enumerated()), id: \.element.id) { index, item in
                    Button {
                        if let url = URL(string: item.repository) { openURL(url) }
                    } label: {
                        SettingsRow(icon: nil, title: item.name, value: item.license, chevron: true)
                    }
                    .buttonStyle(.pressable)
                }
            }
        }
        .task { await status?.load() }
    }
}
