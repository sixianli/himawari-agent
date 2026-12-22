import HimawariCore
import HimawariDesign
import SwiftUI

struct LicensesPage: View {
    private struct Linked: Identifiable {
        let item: HimawariCore.ThirdPartyLicense
        let url: URL
        var id: String { item.id }
    }

    private static let linked = ThirdPartyLicenses.all.compactMap { item in
        URL(string: item.repository).map { Linked(item: item, url: $0) }
    }

    var body: some View {
        GroupedPage(M.aboutLicenses) {
            Section {
                ForEach(Self.linked) { license in
                    Link(destination: license.url) {
                        HerLinkLabel(title: license.item.name, value: license.item.license)
                    }
                }
            }
        }
    }
}
