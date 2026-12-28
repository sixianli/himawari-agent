import HimawariManage
import SwiftUI

struct StableContent<Key: Equatable & Sendable, Content: View>: View, Equatable {
    nonisolated let key: Key
    @ViewBuilder let content: () -> Content

    nonisolated static func == (lhs: StableContent, rhs: StableContent) -> Bool {
        lhs.key == rhs.key
    }

    var body: some View {
        content()
    }
}

struct HerSheet: Identifiable {
    let opening: HerOpening?
    let id = "her"
}

struct HerSheetKey: Equatable, Sendable {
    let listening: ObjectIdentifier?
    let actions: ObjectIdentifier?
    let senses: ObjectIdentifier?
    let passkeys: Bool
    let opening: HerOpening?
    let threadId: String?
}
