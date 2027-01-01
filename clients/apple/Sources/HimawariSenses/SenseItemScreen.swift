import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

struct SenseItemScreen: View {
    let model: SensesModel
    let item: SenseItem
    var abilities: AnyView? = nil
    let back: () -> Void

    var body: some View {
        switch model.screen(item) {
        case .intro: SenseIntroView(model: model, item: item, abilities: abilities, back: back)
        case .denied: SenseDeniedView(item: item)
        case .detail where item == .health: HealthDetailView(model: model)
        case .detail where item == .photos: PhotosDetailView(model: model, abilities: abilities)
        case .detail where item == .location: LocationPage(model: model)
        case .detail: SenseDetailView(model: model, item: item, abilities: abilities)
        }
    }
}

struct SenseIntroView: View {
    let model: SensesModel
    let item: SenseItem
    var abilities: AnyView? = nil
    let back: () -> Void
    @Environment(\.senseOpensAutomatically) private var opensAutomatically

    var body: some View {
        GroupedPage(item.name) {
            SenseHeadline(item: item, text: item.text("headline"))
            Section {
                DetailText(L.text("intro.records"), item.text("records"))
                if let keepText { DetailText(L.text("intro.keep"), keepText) }
                DetailText(L.text("intro.where"), item == .photos ? item.text("where") : L.text("intro.whereValue"))
            }
            SenseActions(
                primary: L.format("intro.open", item.name),
                secondary: L.text("intro.later"),
                busy: model.working == item,
                primaryAction: { Task { await model.turnOn(item) } },
                secondaryAction: back
            )
            if let abilities { abilities }
        }
        .task {
            guard opensAutomatically else { return }
            try? await Task.sleep(for: .milliseconds(600))
            await model.turnOn(item)
        }
    }

    private var keepText: String? {
        if item.isMirror || item == .photos { return item.text("keep") }
        if item == .health { return model.healthFallbackDays.map { L.format("item.health.keep", $0) } }
        if let days = model.retention(item)?.days ?? model.configuredRetention(item) {
            return L.format("intro.keepTrack", days)
        }
        return L.text("intro.keepUntilDeleted")
    }
}

private struct SenseHeadline: View {
    let item: SenseItem
    let text: String
    var detail: String?

    var body: some View {
        Section {
            VStack(spacing: DesignTokens.Senses.introTitleGap) {
                Icon(item.largeIcon, size: DesignTokens.Senses.introIcon)
                    .foregroundStyle(Color.hmText)
                Text(text)
                    .font(.title2.bold())
                    .foregroundStyle(Color.hmText)
                if let detail {
                    Text(detail)
                        .font(.body)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
        }
    }
}

private struct SenseActions: View {
    let primary: String
    let secondary: String?
    let busy: Bool
    let primaryAction: () -> Void
    let secondaryAction: () -> Void

    var body: some View {
        Section {
            VStack(spacing: DesignTokens.Senses.actionGap) {
                Button(primary, action: primaryAction)
                    .prominentButton(.bordered)
                    .allowsHitTesting(!busy)
                if let secondary {
                    Button(secondary, action: secondaryAction)
                        .prominentButton(.secondary)
                }
            }
            .controlSize(.large)
            .buttonSizing(.flexible)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }
}

struct SenseDeniedView: View {
    let item: SenseItem
    @Environment(\.openURL) private var openURL

    var body: some View {
        GroupedPage(item.name) {
            SenseHeadline(item: item, text: item.text("denied"), detail: L.text("denied.body") + "\n" + item.text("deniedDetail"))
            SenseActions(
                primary: L.text("denied.openSettings"),
                secondary: nil,
                busy: false,
                primaryAction: openSettings,
                secondaryAction: {}
            )
        }
    }

    private func openSettings() {
        #if canImport(UIKit)
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        #endif
    }
}

extension EnvironmentValues {
    @Entry public var senseOpensAutomatically: Bool = false
}
