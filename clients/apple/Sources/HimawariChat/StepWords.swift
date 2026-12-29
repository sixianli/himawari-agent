import HimawariCore

extension ProcessStep {
    var said: String {
        guard isOnOwnerMac, !title.isEmpty else { return title }
        return titleOnOwnerMac ?? L.format("process.onOwnerMac", title)
    }

    func heading(_ result: StepResult?) -> String {
        guard title.isEmpty else { return said }
        guard let written = result?.title else { return L.text(outcome == .underWay ? "tasks.step.unnamedUnderWay" : "tasks.step.unnamed") }
        return isOnOwnerMac ? L.format("process.onOwnerMac", written) : written
    }

    func ending(_ result: StepResult?) -> String {
        switch outcome {
        case .underWay: L.text("tasks.step.running")
        case .stopped: L.text("tasks.step.stopped")
        case .done: result?.result ?? L.text("tasks.step.done")
        case .failed: result.map { L.format("tasks.step.failedBecause", $0.result) } ?? L.text("tasks.step.notDone")
        }
    }
}

extension String {
    var placeOnOneLine: String {
        let dot = " · "
        let place = L.format("process.onOwnerMac", "")
        guard place.hasPrefix(dot), hasSuffix(place) else { return self }
        return "\(dropLast(place.count)) ·\u{00A0}\(place.dropFirst(dot.count).keptOnOneLine)"
    }
}

extension StringProtocol {
    var keptOnOneLine: String {
        map { $0 == " " ? "\u{00A0}" : $0.isASCII ? String($0) : "\u{2060}\($0)" }.joined()
    }
}

extension StepTally {
    func after(_ heading: String) -> String {
        guard total > 0 else { return heading }
        return failed > 0 ? L.format("tasks.round.tallyFailed", heading, total, failed) : L.format("tasks.round.tally", heading, total)
    }
}
