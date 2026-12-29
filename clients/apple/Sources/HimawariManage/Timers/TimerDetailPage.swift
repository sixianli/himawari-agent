import HimawariCore
import HimawariDesign
import SwiftUI

struct TimerDetailPage: View {
    static let shownWords = 3
    static let shownResultLines = 3

    let store: TimersStore
    let timerId: String
    let back: () -> Void
    var now: () -> Date = Date.init
    @State private var cancelling = false
    @State private var allWords = false
    @State private var fullResult = false

    var body: some View {
        let timer = store.timer(timerId).flatMap { $0.isShown ? $0 : nil }
        GroupedPage(timer.map { M.timerKind($0.kind) } ?? M.timersTitle) {
            if let timer {
                content(timer)
                facts(timer)
                actions(timer)
            }
        }
        .confirmationDialog(timer?.name ?? "", isPresented: $cancelling, titleVisibility: .visible) {
            Button(M.timerCancel, role: .destructive) {
                if let timer { change(timer, .cancel) }
            }
        } message: {
            Text(cancelWarning(timer))
        }
        .alert(M.timerChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    private func content(_ timer: OwnerTimer) -> some View {
        Section {
            if let condition = timer.condition {
                DetailText(M.conditionLabel, condition)
            }
            DetailText(M.timerTaskLabel, timer.task)
        }
    }

    private func facts(_ timer: OwnerTimer) -> some View {
        Section {
            if timer.kind == .condition {
                DetailText(M.conditionCheckLabel, TimerText.checkDetail(timer, now: now()))
                DetailFact(M.conditionMetLabel, M.conditionMet(timer.runCount))
            } else {
                DetailText(M.timerWhenLabel, TimerText.whenDetail(timer, now: now()))
            }
            byFact(timer)
            if let last = lastLine(timer) {
                DetailBlock(M.timerLastLabel) {
                    Button { fullResult.toggle() } label: {
                        Text(last)
                            .foregroundStyle(Color.hmText)
                            .multilineTextAlignment(.leading)
                            .lineLimit(fullResult ? nil : Self.shownResultLines)
                    }
                }
            }
            if timer.kind != .condition, timer.runCount > 0 {
                DetailFact(M.timerRanLabel, M.timerRanDetail(timer.runCount, timer.spentMicros))
            }
            if let budget = timer.runBudgetMicros {
                DetailFact(M.timerBudgetLabel, M.money(budget))
            }
        }
    }

    private func byFact(_ timer: OwnerTimer) -> some View {
        let words = timer.ownerWordLines
        let shown = allWords ? words : Array(words.prefix(Self.shownWords))
        return DetailBlock(M.timerByLabel) {
            Text(M.timerByOn(timer.createdBy, timer.createdAt))
                .foregroundStyle(Color.hmText)
            ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                Text(M.quoted(line))
                    .font(.subheadline)
                    .foregroundStyle(Color.hmMuted)
            }
            if shown.count < words.count {
                Button { allWords = true } label: {
                    Text(M.timerMoreWords(words.count - shown.count))
                        .font(.subheadline)
                        .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
                        .contentShape(Rectangle())
                }
            }
        }
    }

    private func lastLine(_ timer: OwnerTimer) -> String? {
        if let result = timer.lastResult { return TimerText.when(result.at, now: now()) + " · " + result.text }
        if timer.kind == .condition { return nil }
        return timer.lastAt.map { TimerText.when($0, now: now()) }
    }

    @ViewBuilder
    private func actions(_ timer: OwnerTimer) -> some View {
        let busy = store.working.contains(timer.timerId)
        if timer.canPause {
            Section {
                Button(timer.status == .paused ? M.timerResume : M.timerPause) {
                    change(timer, timer.status == .paused ? .resume : .pause)
                }
            }
            .disabled(busy)
        }
        DestructiveRow(title: M.timerCancel, consequence: cancelWarning(timer)) { cancelling = true }
            .disabled(busy)
    }

    private func cancelWarning(_ timer: OwnerTimer?) -> String {
        timer?.kind == .condition ? M.conditionCancelWarning : M.timerCancelWarning
    }

    private func change(_ timer: OwnerTimer, _ action: OwnerTimer.Action) {
        Task {
            await store.change(timer, action, reason: M.timerReason(action, timer.name))
            if action == .cancel, store.timer(timerId)?.isShown != true { back() }
        }
    }
}
