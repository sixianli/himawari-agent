import Foundation
import HimawariManage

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
