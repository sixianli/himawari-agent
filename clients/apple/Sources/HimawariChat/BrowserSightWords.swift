import Foundation
import HimawariCore

struct BrowserSightWords: Equatable {
    let short: String
    let besidePicture: String?
    let title: String
    let details: [String]
    let offersAnotherTry: Bool

    init?(_ sight: BrowserSight, waited: TimeInterval) {
        let site = sight.site.isEmpty ? L.text("browser.sight.thePage") : sight.site
        let seconds = String(Int(waited))
        switch sight.phase {
        case .shown:
            guard let loading = sight.loading, let slow = sight.slowAfter, waited >= slow else { return nil }
            let next = loading.site.isEmpty ? L.text("browser.sight.thePage") : loading.site
            short = L.format("browser.sight.opening", next)
            title = short
            details = [L.format("browser.sight.noAnswerYet", seconds)]
            offersAnotherTry = false
        case .idle:
            short = L.text("browser.live.noPage")
            title = short
            details = []
            offersAnotherTry = false
        case .opening:
            short = L.format("browser.sight.opening", site)
            title = short
            let slow = sight.slowAfter.map { waited >= $0 } ?? false
            details = (slow ? [L.format("browser.sight.noAnswerYet", seconds)] : []) + (sight.attempt > 1 ? [L.text("browser.sight.reopening")] : [])
            offersAnotherTry = false
        case .unanswered:
            short = L.format("browser.sight.notOpened", site)
            title = short
            details = [L.format(sight.attempt > 1 ? "browser.sight.unansweredAfterReopening" : "browser.sight.unanswered", seconds)]
            offersAnotherTry = true
        case .failed:
            short = L.format("browser.sight.notOpened", site)
            title = short
            details = [L.text(Self.reasons[sight.why ?? ""] ?? "browser.sight.why.other")]
            offersAnotherTry = true
        case .refused:
            short = L.format("browser.sight.refusedShort", site)
            title = L.format("browser.sight.refused", site)
            details = []
            offersAnotherTry = false
        case .needsYou:
            short = L.format("browser.sight.needsYouShort", site)
            title = L.format("browser.sight.needsYou", site)
            details = []
            offersAnotherTry = false
        }
        switch sight.phase {
        case .shown, .idle, .opening: besidePicture = nil
        case .unanswered, .failed, .refused, .needsYou: besidePicture = short
        }
    }

    private static let reasons = [
        "not_allowed": "browser.sight.why.notAllowed",
        "no_such_site": "browser.sight.why.noSuchSite",
        "certificate": "browser.sight.why.certificate",
        "hung_up": "browser.sight.why.hungUp",
        "stopped": "browser.sight.why.stopped",
    ]
}
