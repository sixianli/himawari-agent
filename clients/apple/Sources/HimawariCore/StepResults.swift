import Foundation

public struct StepResult: Sendable, Equatable, Codable, Identifiable {
    public let itemId: String
    public let title: String?
    public let result: String

    public init(itemId: String, title: String? = nil, result: String) {
        self.itemId = itemId
        self.title = title
        self.result = result
    }

    public var id: String { itemId }
}

public enum StepOutcome: Sendable, Equatable {
    case underWay
    case done
    case failed
    case stopped
}

public extension ProcessStep {
    var outcome: StepOutcome {
        switch phase {
        case .started, .updated, .waiting: .underWay
        case .failed, .unavailable: .failed
        case .stopped: .stopped
        case .completed, .unrecognized: .done
        }
    }

    var canHaveResult: Bool {
        phase == .completed || phase == .failed || phase == .unavailable
    }
}

public struct StepTally: Sendable, Equatable {
    public let total: Int
    public let failed: Int

    public init(_ steps: [ProcessStep]) {
        total = steps.count
        failed = steps.count { $0.outcome == .failed }
    }
}

public extension DeviceAPI {
    static let stepsWrittenAtOnce = 8
    static let stepResultsPerRead = 200

    func stepResults(threadId: String, runId: String, locale: AnswerLocale, itemIds: [String], write: Bool) async throws -> [StepResult] {
        struct Payload: Encodable {
            let threadId: String
            let runId: String
            let locale: AnswerLocale
            let itemIds: [String]
            let write: Bool
        }
        struct Snapshot: Decodable { let results: [StepResult] }
        let payload = Payload(threadId: threadId, runId: runId, locale: locale, itemIds: itemIds, write: write)
        let snapshot: Snapshot = try await threadSnapshot(type: "thread.step_results", payload: payload)
        return snapshot.results
    }
}
