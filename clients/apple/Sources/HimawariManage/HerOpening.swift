import Foundation

public struct HerOpening: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case approvals(approvalId: String?)
        case devices(highlighted: String?)
        case memoryBatch([String])
        case dataExport
        case models
        case skill(String)
        case doneActions
        case owed([String])
        case project(String)
    }

    public let target: Target
    private let id = UUID()

    public init(_ target: Target) {
        self.target = target
    }

    var pages: [HerPage.Page] {
        switch target {
        case .approvals: [.approvals]
        case .devices: [.devices]
        case .memoryBatch: [.memory]
        case .dataExport: [.yourData, .exportData]
        case .models: [.model]
        case .skill(let name): [.skills, .skill(name)]
        case .doneActions: [.doneActions]
        case .owed(let itemIds): [.owed] + (itemIds.count == 1 ? [.owedThing(itemIds[0])] : [])
        case .project(let projectId): [.projects, .project(projectId)]
        }
    }

    var approvalId: String? {
        if case .approvals(let approvalId) = target { approvalId } else { nil }
    }

    var highlightedDevice: String? {
        if case .devices(let highlighted) = target { highlighted } else { nil }
    }

    var memoryOpening: MemoryRootView.Opening? {
        if case .memoryBatch(let ids) = target { .batch(ids) } else { nil }
    }
}
