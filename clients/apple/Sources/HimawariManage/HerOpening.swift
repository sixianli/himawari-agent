import Foundation
import HimawariCore

public struct HerOpening: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case tasks
        case approvals(approvalId: String?)
        case devices(highlighted: String?)
        case memoryBatch([String])
        case dataExport
        case models
        case soul
        case skill(String)
        case owed([String])
        case project(String)
        case projectLine(ProjectLinePlace)
    }

    public let target: Target
    private let id = UUID()

    public init(_ target: Target) {
        self.target = target
    }

    var root: HerPage.Root {
        switch target {
        case .tasks, .approvals, .owed: .tasks
        case .devices, .memoryBatch, .dataExport, .models, .soul, .skill, .project, .projectLine: .himawari
        }
    }

    var pages: [HerPage.Page] {
        switch target {
        case .tasks: []
        case .approvals: [.approvals]
        case .devices: [.devices]
        case .memoryBatch: [.memory]
        case .dataExport: [.yourData, .exportData]
        case .models: [.model]
        case .soul: [.soul]
        case .skill(let name): [.skills, .skill(name)]
        case .owed(let itemIds): [.ahead] + (itemIds.count == 1 ? [.owedThing(itemIds[0])] : [])
        case .project(let projectId): [.projects, .project(projectId)]
        case .projectLine(let place): [.projects, .project(place.projectId), .projectLine(place)]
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
