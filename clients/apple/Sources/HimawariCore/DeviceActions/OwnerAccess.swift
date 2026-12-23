import Foundation

public struct OwnerAccess: Equatable, Sendable {
    public let reads: Bool
    public let changes: Bool
    public let sends: Bool

    public init(reads: Bool, changes: Bool = false, sends: Bool = false) {
        self.reads = reads
        self.changes = changes
        self.sends = sends
    }

    public init?(granted: [String]?) {
        guard let granted, !granted.isEmpty else { return nil }
        self.init(reads: granted.contains("read"), changes: granted.contains("change"), sends: granted.contains("send"))
    }

    public static func onDevice(
        sense: SenseState?,
        permission: DevicePermissionStatus?,
        allowedActions: [String],
        readOnlyActions: Set<String>
    ) -> OwnerAccess {
        let usable = permission == .authorized
        return OwnerAccess(
            reads: sense == .on || (usable && allowedActions.contains { readOnlyActions.contains($0) }),
            changes: usable && allowedActions.contains { !readOnlyActions.contains($0) }
        )
    }

    public var isNothing: Bool { !reads && !changes && !sends }
}
