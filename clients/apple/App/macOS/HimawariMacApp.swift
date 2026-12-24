import HimawariMacUI
import SwiftUI

@main
enum HimawariMacEntry {
    @MainActor static func main() {
        MacChromeNativeHost.runIfCalled()
        MacSoftwareTrial.runIfCalled()
        HimawariMacApp.main()
    }
}

struct HimawariMacApp: App {
    @NSApplicationDelegateAdaptor(MacAppDelegate.self) private var delegate

    var body: some Scene {
        MacScenes(delegate: delegate)
    }
}
