#if os(macOS)
import Foundation
import Observation
import Sparkle

@MainActor
@Observable
final class MacUpdater {
    private(set) var canCheck = false
    private(set) var checksAutomatically = false
    @ObservationIgnored private let controller: SPUStandardUpdaterController
    @ObservationIgnored private var observation: NSKeyValueObservation?
    @ObservationIgnored let mover: MacAppMover?

    static func isConfigured(feed: Any?, publicKey: Any?) -> Bool {
        guard let feed = feed as? String, let url = URL(string: feed), url.scheme == "https", url.host() != nil else { return false }
        guard let publicKey = publicKey as? String, let data = Data(base64Encoded: publicKey) else { return false }
        return data.count == 32
    }

    static func forMainBundle() -> MacUpdater? {
        let bundle = Bundle.main
        guard isConfigured(
            feed: bundle.object(forInfoDictionaryKey: "SUFeedURL"),
            publicKey: bundle.object(forInfoDictionaryKey: "SUPublicEDKey")
        ) else { return nil }
        return MacUpdater(mover: MacAppMover.forMainBundle())
    }

    private init(mover: MacAppMover?) {
        self.mover = mover
        controller = SPUStandardUpdaterController(startingUpdater: mover == nil, updaterDelegate: nil, userDriverDelegate: nil)
        canCheck = mover != nil || controller.updater.canCheckForUpdates
        checksAutomatically = controller.updater.automaticallyChecksForUpdates
        observation = controller.updater.observe(\.canCheckForUpdates, options: [.new]) { @Sendable [weak self] updater, _ in
            let value = updater.canCheckForUpdates
            Task { @MainActor in self?.canCheck = self?.mover != nil || value }
        }
    }

    func checkForUpdates() {
        if let mover {
            mover.offer(.update)
            return
        }
        controller.checkForUpdates(nil)
    }

    func setChecksAutomatically(_ on: Bool) {
        controller.updater.automaticallyChecksForUpdates = on
        checksAutomatically = controller.updater.automaticallyChecksForUpdates
    }
}
#endif
