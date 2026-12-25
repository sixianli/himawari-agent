import Accessibility
import HimawariCore
import HimawariDesign
import SwiftUI

public typealias KeepsSecret = @MainActor (_ password: String, _ kept: @escaping @MainActor (PasswordSaid) -> Void, _ close: @escaping @MainActor () -> Void) -> AnyView

extension EnvironmentValues {
    @Entry public var chatKeepsSecret: KeepsSecret? = nil
    @Entry public var chatPasswordCardWaiting = false
}

public struct SecretToKeep: Identifiable {
    public let id = UUID()
    public let password: String

    public init(password: String) {
        self.password = password
    }
}

public enum HeldSecretWords {
    public static func standing(_ outcome: PasswordOutcome) -> String {
        L.text(outcome == .filled ? "secret.standing.filled" : "secret.standing")
    }
    public static var kept: String { L.text("secret.kept") }
}

public struct HeldSecretBar: View {
    private let place: TypedSecret.Place
    private let cardWaiting: Bool
    private let sendAnyway: @MainActor () -> Void
    private let keep: (@MainActor () -> Void)?

    public init(place: TypedSecret.Place, cardWaiting: Bool = false, sendAnyway: @escaping @MainActor () -> Void, keep: (@MainActor () -> Void)?) {
        self.place = place
        self.cardWaiting = cardWaiting
        self.sendAnyway = sendAnyway
        self.keep = keep
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.replyQuoteGap) {
            Text(L.text(place == .whole ? "secret.held.whole" : "secret.held.inside"))
                .hmType(DesignTokens.TypeScale.secondary)
                .foregroundStyle(Color.hmText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("chat.secret.held")
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DesignTokens.Chat.replyQuoteGap) { buttons(aside: place == .whole ? .flexible : .fitted) }
                VStack(spacing: DesignTokens.Chat.replyQuoteGap) { buttons(aside: .flexible) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .onAppear { AccessibilityNotification.Announcement(L.text(place == .whole ? "secret.held.whole" : "secret.held.inside")).post() }
    }

    @ViewBuilder
    private func buttons(aside: ButtonSizing) -> some View {
        Button(action: sendAnyway) { words("secret.sendAnyway") }
            .prominentButton(.secondary)
            .controlSize(.large)
            .buttonSizing(aside)
            .accessibilityIdentifier("chat.secret.sendAnyway")
        if let keep {
            Button(action: keep) { words(cardWaiting ? "secret.keep.card" : place == .whole ? "secret.keep.whole" : "secret.keep.inside") }
                .prominentButton(.bordered)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .accessibilityIdentifier("chat.secret.keep")
        }
    }

    private func words(_ key: String) -> some View {
        Text(L.text(key))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }
}
