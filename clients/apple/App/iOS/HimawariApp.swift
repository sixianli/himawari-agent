import AppIntents
import HimawariListenUI
import HimawariShell
import SwiftUI
import UIKit

@main
struct HimawariApp: App {
    @UIApplicationDelegateAdaptor(HimawariAppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            HimawariRootView()
        }
    }
}

struct HimawariAppIntents: AppIntentsPackage {
    static var includedPackages: [any AppIntentsPackage.Type] {
        [HimawariListenIntents.self]
    }
}

struct HimawariShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkToHimawariIntent(),
            phrases: ["和 \(.applicationName) 说话", "叫 \(.applicationName)", "\(.applicationName)"],
            shortTitle: "和 Himawari 说话",
            systemImageName: "waveform"
        )
    }
}
