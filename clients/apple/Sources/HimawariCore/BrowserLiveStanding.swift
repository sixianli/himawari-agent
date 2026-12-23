public enum BrowserLiveStanding: Sendable, Equatable {
    case working
    case waitingForOwner
    case stopped
    case idle

    public init(runs: [ThreadRunSummary], answering: Bool, waitsForOwner: (String) -> Bool) {
        if let working = runs.last(where: \.isWorking) {
            self = waitsForOwner(working.runId) ? .waitingForOwner : .working
        } else if answering {
            self = .working
        } else if runs.contains(where: \.awaitsApproval) {
            self = .waitingForOwner
        } else {
            self = runs.last?.status == "cancelled" ? .stopped : .idle
        }
    }

    public var isUnderWay: Bool {
        self == .working || self == .waitingForOwner
    }
}

public extension [ThreadRunSummary] {
    var stoppable: ThreadRunSummary? {
        last(where: \.isWorking) ?? last(where: \.awaitsApproval)
    }
}
