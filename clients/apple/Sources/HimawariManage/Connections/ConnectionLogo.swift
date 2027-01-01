import HimawariCore
import HimawariDesign
import SwiftUI

struct ConnectionLogo: View {
    let app: AppConnection

    private var fallback: IconName { app.name == GmailStore.source ? .mail : .apps }

    var body: some View {
        if let light = app.logo?.light {
            AppLogo(light: light, dark: app.logo?.dark, fallback: fallback)
        } else {
            ServiceLogo(.app(app.name), fallback: fallback)
        }
    }
}
