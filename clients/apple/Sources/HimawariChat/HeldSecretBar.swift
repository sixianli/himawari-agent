import Accessibility
import HimawariCore
import HimawariDesign
import SwiftUI

public typealias KeepsSecret = @MainActor (_ password: String, _ kept: @escaping @MainActor () -> Void, _ close: @escaping @MainActor () -> Void) -> AnyView

extension EnvironmentValues {
    @Entry public var chatKeepsSecret: KeepsSecret? = nil
}

public struct SecretToKeep: Identifiable {
    public let id = UUID()
    public let password: String

    public init(password: String) {
        self.password = password
    }
}

public enum HeldSecretWords {
    public static var standing: String { L.text("secret.standing") }
    public static var kept: String { L.text("secret.kept") }
}

public struct HeldSecretBar: View {
    private let place: TypedSecret.Place
    private let sendAnyway: @MainActor () -> Void
    private let keep: (@MainActor () -> Void)?

    public init(place: TypedSecret.Place, sendAnyway: @escaping @MainActor () -> Void, keep: (@MainActor () -> Void)?) {
        self.place = place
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
                HStack(spacing: DesignTokens.Chat.replyQuoteGap) { buttons }
                VStack(spacing: DesignTokens.Chat.replyQuoteGap) { buttons }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .onAppear { AccessibilityNotification.Announcement(L.text(place == .whole ? "secret.held.whole" : "secret.held.inside")).post() }
    }

    @ViewBuilder
    private var buttons: some View {
        Button(L.text("secret.sendAnyway"), action: sendAnyway)
            .prominentButton(.secondary)
            .controlSize(.large)
            .buttonSizing(.flexible)
            .accessibilityIdentifier("chat.secret.sendAnyway")
        if let keep {
            Button(L.text(place == .whole ? "secret.keep.whole" : "secret.keep.inside"), action: keep)
                .prominentButton(.bordered)
                .controlSize(.large)
                .buttonSizing(.flexible)
                .accessibilityIdentifier("chat.secret.keep")
        }
    }
}
