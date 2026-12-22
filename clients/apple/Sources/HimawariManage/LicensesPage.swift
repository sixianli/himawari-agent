import HimawariCore
import HimawariDesign
import SwiftUI

struct LicensesPage: View {
    var body: some View {
        GroupedPage(M.aboutLicenses) {
            Section {
                ForEach(ThirdPartyLicenses.all) { item in
                    if let url = URL(string: item.repository) {
                        Link(destination: url) {
                            HerLinkLabel(title: item.name, value: item.license)
                        }
                    }
                }
            }
        }
    }
}
