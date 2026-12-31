import HimawariCore
import HimawariDesign
import SwiftUI

struct TimerDaySections: View {
    let store: TimersStore
    let timers: [OwnerTimer]
    let now: Date
    @Binding var cancelling: OwnerTimer?
    @Environment(\.calendar) private var calendar

    var body: some View {
        let days = TimerList.days(timers, calendar: calendar)
        let firstDay = days.first?.id
        ForEach(days) { day in
            Text(SystemDate.day(day.day, now: now))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.hmText)
                .padding(.top, day.id == firstDay ? 0 : TasksLayout.dayTop)
                .withoutCard(inset: TasksLayout.lineGap)
                .accessibilityAddTraits(.isHeader)
            ForEach(day.timers) { timer in
                TimerSlot(timer: timer)
                    .changesTimer(timer, in: store, cancelling: $cancelling)
            }
        }
    }
}

struct TimerSlot: View {
    let timer: OwnerTimer
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        NavigationLink(value: HerPage.Page.timer(timer.timerId)) {
            layout {
                if let next = timer.nextAt { clock(next) }
                TimerWords(timer: timer, line: M.timerHappens(timer), icon: TimerText.icon(timer))
            }
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .wholeRowLink()
        .withoutCard()
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("timer-slot-\(timer.timerId)")
    }

    private var layout: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: TasksLayout.lineGap))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: TasksLayout.columnGap))
    }

    private func clock(_ date: Date) -> some View {
        ZStack(alignment: .leading) {
            Text(TimerText.widest(like: date)).hidden()
            Text(date, format: TimerText.clock)
        }
        .fontWeight(.semibold)
        .monospacedDigit()
        .foregroundStyle(Color.hmText)
        .lineLimit(1)
        .fixedSize()
    }
}

struct TimerWords: View {
    let timer: OwnerTimer
    let line: String
    var icon: IconName? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: TasksLayout.lineGap) {
            Text(timer.name)
                .foregroundStyle(Color.hmText)
                .lineLimit(TasksLayout.nameLines)
            HStack(alignment: .firstTextBaseline, spacing: TasksLayout.kindGap) {
                if let icon {
                    Icon(icon, share: TasksLayout.kindIconShare, of: DesignTokens.TypeScale.secondary)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] }
                }
                Text(line)
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Color.hmMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ChangesTimer: ViewModifier {
    let store: TimersStore
    let timer: OwnerTimer
    @Binding var cancelling: OwnerTimer?

    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button(role: .destructive) { cancelling = timer } label: { Text(M.timerCancel) }
                if timer.canPause { pauseButton.tint(Color.hmMuted) }
            }
            .contextMenu {
                if timer.canPause { pauseButton }
                Button(role: .destructive) { cancelling = timer } label: { Text(M.timerCancel) }
            }
    }

    private var pauseButton: some View {
        Button(timer.status == .paused ? M.timerResume : M.timerPause) {
            let action: OwnerTimer.Action = timer.status == .paused ? .resume : .pause
            Task { await store.change(timer, action, reason: M.timerReason(action, timer.name)) }
        }
        .disabled(store.working.contains(timer.timerId))
    }
}

extension View {
    func changesTimer(_ timer: OwnerTimer, in store: TimersStore, cancelling: Binding<OwnerTimer?>) -> some View {
        modifier(ChangesTimer(store: store, timer: timer, cancelling: cancelling))
    }

    func confirmsTimerCancel(_ cancelling: Binding<OwnerTimer?>, in store: TimersStore) -> some View {
        confirmationDialog(cancelling.wrappedValue?.name ?? "", isPresented: Binding(get: { cancelling.wrappedValue != nil }, set: { if !$0 { cancelling.wrappedValue = nil } }), titleVisibility: .visible) {
            Button(M.timerCancel, role: .destructive) {
                if let timer = cancelling.wrappedValue {
                    Task { await store.change(timer, .cancel, reason: M.timerReason(.cancel, timer.name)) }
                }
            }
        } message: {
            Text(cancelling.wrappedValue?.kind == .condition ? M.conditionCancelWarning : M.timerCancelWarning)
        }
        .alert(M.timerChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }
}

enum TimerText {
    static let clock = Date.FormatStyle(date: .omitted, time: .shortened)

    static func widest(like date: Date) -> String {
        let late = Calendar.current.date(bySettingHour: 22, minute: 0, second: 0, of: date) ?? date
        return late.formatted(clock)
    }

    static func icon(_ timer: OwnerTimer) -> IconName { timer.kind == .reminder ? .bell : .flower }

    static func when(_ date: Date, now: Date) -> String { M.dayAndTime(date, now: now) }

    static func line(_ timer: OwnerTimer, now: Date) -> String {
        if timer.kind == .condition { return M.conditionCheck(timer.checkEveryMinutes) }
        let next = timer.status == .paused ? nil : timer.nextAt.map { when($0, now: now) }
        let repeats = timer.kind == .recurring || next == nil ? timer.schedule : nil
        return [next, repeats].compactMap { $0 }.joined(separator: " · ")
    }

    static func checkDetail(_ timer: OwnerTimer, now: Date) -> String {
        var parts = [M.conditionCheck(timer.checkEveryMinutes)]
        if let last = timer.lastAt { parts.append(M.conditionChecked(when(last, now: now))) }
        return parts.joined(separator: " · ")
    }

    static func whenDetail(_ timer: OwnerTimer, now: Date) -> String {
        if timer.status == .paused { return timer.schedule + " · " + M.timerPaused }
        guard let next = timer.nextAt else { return timer.schedule }
        return timer.schedule + " · " + M.timerNext(when(next, now: now))
    }
}
