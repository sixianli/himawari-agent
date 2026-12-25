import SwiftUI

struct StableContent<Key: Equatable, Content: View>: View, @MainActor Equatable {
    let key: Key
    @ViewBuilder let content: () -> Content

    static func == (lhs: StableContent, rhs: StableContent) -> Bool {
        lhs.key == rhs.key
    }

    var body: some View {
        content()
    }
}

struct HerSheetKey: Equatable {
    let listening: ObjectIdentifier?
    let actions: ObjectIdentifier?
    let senses: ObjectIdentifier?
    let passkeys: Bool
    let opensDevices: Bool
    let highlightsDevice: String?
    let opensMemoryBatch: [String]?
    let opensDataExport: Bool
    let opensModels: Bool
    let opensSkill: String?
    let opensDoneActions: Bool
    let threadId: String?
}
