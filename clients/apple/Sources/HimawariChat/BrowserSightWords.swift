import Foundation
import HimawariCore

struct BrowserSightWords: Equatable {
    let short: String
    let site: String?
    let outcome: String
    let title: String
    let details: [String]
    let offersAnotherTry: Bool
    let isOpening: Bool

    init?(_ sight: BrowserSight, waited: TimeInterval) {
        let named = sight.site.isEmpty ? L.text("browser.sight.thePage") : sight.site
        let seconds = String(Int(waited))
        isOpening = sight.phase == .opening || sight.phase == .shown
        switch sight.phase {
        case .shown:
            guard let loading = sight.loading, let slow = sight.slowAfter, waited >= slow else { return nil }
            let next = loading.site.isEmpty ? L.text("browser.sight.thePage") : loading.site
            short = L.format("browser.sight.opening", next)
            site = next
            outcome = L.text("browser.sight.openingOnly")
            title = short
            details = [L.format("browser.sight.noAnswerYet", seconds)]
            offersAnotherTry = false
        case .idle:
            short = L.text("browser.live.noPage")
            site = nil
            outcome = short
            title = short
            details = []
            offersAnotherTry = false
        case .opening:
            short = L.format("browser.sight.opening", named)
            site = named
            outcome = L.text("browser.sight.openingOnly")
            title = short
            let slow = sight.slowAfter.map { waited >= $0 } ?? false
            details = (slow ? [L.format("browser.sight.noAnswerYet", seconds)] : []) + (sight.attempt > 1 ? [L.text("browser.sight.reopening")] : [])
            offersAnotherTry = false
        case .unanswered:
            short = L.format("browser.sight.notOpened", named)
            site = named
            outcome = L.text("browser.sight.notOpenedOnly")
            title = short
            details = [L.format(sight.attempt > 1 ? "browser.sight.unansweredAfterReopening" : "browser.sight.unanswered", seconds)]
            offersAnotherTry = true
        case .failed:
            short = L.format("browser.sight.notOpened", named)
            site = named
            outcome = L.text("browser.sight.notOpenedOnly")
            title = short
            details = [L.text(Self.reasons[sight.why ?? ""] ?? "browser.sight.why.other")]
            offersAnotherTry = true
        case .refused:
            short = L.format("browser.sight.refusedShort", named)
            site = named
            outcome = L.text("browser.sight.refusedOnly")
            title = L.format("browser.sight.refused", named)
            details = sight.hasPicture ? [] : [OwnDevice.text("browser.phone.tryOwnNetwork")]
            offersAnotherTry = !sight.hasPicture
        case .needsYou:
            short = L.format("browser.sight.needsYouShort", named)
            site = named
            outcome = L.text("browser.sight.needsYouOnly")
            title = [L.format("browser.sight.needsYou", named), OwnDevice.text("browser.phone.orSwitch")].joined(separator: L.text("browser.phone.between"))
            details = []
            offersAnotherTry = false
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
