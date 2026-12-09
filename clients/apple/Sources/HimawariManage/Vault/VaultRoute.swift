import HimawariCore

enum VaultRoute: Hashable {
    case list
    case add
    case manual
    case item(String)
    case replace(String, VaultItemField)
    case security
}

struct VaultNav {
    let push: (VaultRoute) -> Void
    let pop: () -> Void
    let backToList: () -> Void
}
