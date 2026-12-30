import HimawariCore
import HimawariDesign
import SwiftUI

struct PhoneCardWords {
    let card: PhoneCard
    var now = Date()

    var number: [String] {
        [card.number, M.phoneCardChecked(URL(string: card.numberFrom)?.host ?? card.numberFrom)]
    }

    var agreement: [String] {
        guard let agreeTo = card.agreeTo else { return [M.phoneCardAsksOnly] }
        return agreeTo.times.map { M.phoneCardWindow(day($0.date), $0) }
            + [M.phoneCardPeople(agreeTo.fewestPeople, agreeTo.mostPeople), M.phoneCardPrice(agreeTo.mostYenPerPerson)]
    }

    var told: [String] {
        [M.phoneCardName(card.onBehalfOf, card.bookingName), M.phoneCardCallback(card.callbackNumber)] + card.alsoTell.map { "\($0.what) \($0.value)" }
    }

    var when: [String] {
        let time = card.callAt.map { M.dayAndTime($0, now: now, calendar: card.shopCalendar) } ?? M.phoneCardNow
        return [[time, card.callAtReason].compactMap { $0 }.joined(separator: " · "), M.phoneCardTries(card.tries, every: card.retryAfterMinutes)]
    }

    func day(_ date: String) -> String {
        guard let day = card.shopCalendar.shopTime(date, "12:00") else { return date }
        var style = Date.FormatStyle(locale: .autoupdatingCurrent, calendar: card.shopCalendar, timeZone: card.shopCalendar.timeZone)
        style = style.month().day().weekday(.abbreviated)
        return day.formatted(style)
    }
}

struct PhoneCardFacts: View {
    let card: PhoneCard
    let edit: (() -> Void)?
    @State private var japanese = false

    var body: some View {
        let words = PhoneCardWords(card: card)
        VStack(alignment: .leading, spacing: SL.rowPaddingVertical) {
            PhoneCardFact(title: M.phoneNumber, lines: words.number)
            PhoneCardFact(title: M.phoneCardPurpose, lines: [card.purpose])
            PhoneCardFact(title: M.phoneCardAgree, lines: words.agreement).accessibilityIdentifier("phone-card-agree")
            PhoneCardFact(title: M.phoneCardTells, lines: words.told).accessibilityIdentifier("phone-card-tells")
            PhoneCardFact(title: M.phoneCardOpening, lines: [japanese ? card.opening.words : card.opening.meaning]).accessibilityIdentifier("phone-card-opening")
            Button(japanese ? M.phoneCardShowMeaning : M.phoneCardShowJapanese) { japanese.toggle() }
                .buttonStyle(.glass)
                .accessibilityIdentifier("phone-card-language")
            PhoneCardFact(title: M.phoneCardWhen, lines: words.when).accessibilityIdentifier("phone-card-when")
            PhoneCardFact(title: M.phoneCost, lines: [M.phoneCardCost(card.mostYen, month: card.monthYen, limit: card.mostYenAMonth)])
            if card.overMonth {
                Text(M.phoneCardOverMonth)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmCaution)
                    .accessibilityIdentifier("approval.warning")
            }
            if let edit {
                Button(M.phoneCardChange, action: edit)
                    .buttonStyle(.glass)
                    .accessibilityIdentifier("phone-card-change")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct PhoneCardFact: View {
    let title: String
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(title).foregroundStyle(Color.hmMuted)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line).foregroundStyle(Color.hmText)
            }
        }
        .hmType(DesignTokens.TypeScale.secondary)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

struct ApprovalFacts: View {
    let approval: PendingApproval
    let phoneCards: PhoneCards?
    @State private var editing = false

    var body: some View {
        if let card = approval.display?.card {
            Group {
                if let phoneCards, let phoneCard = approval.display?.phoneCallId.flatMap({ phoneCards.cards[$0] }) {
                    PhoneCardFacts(card: phoneCard) { editing = true }
                        .sheet(isPresented: $editing) {
                            PhoneCardEditor(card: phoneCard, cards: phoneCards) { editing = false }
                                .roomOnMac()
                        }
                } else {
                    ApprovalCardFacts(card: card, showsWarnings: approval.display?.purchase == nil)
                }
            }
            .task(id: approval.display?.phoneCallId) {
                if let callId = approval.display?.phoneCallId { await phoneCards?.load(callId) }
            }
        }
    }
}

struct PhoneCardEditor: View {
    let card: PhoneCard
    let cards: PhoneCards
    let close: () -> Void
    @State private var draft: PhoneCardDraft
    @State private var failed = false

    init(card: PhoneCard, cards: PhoneCards, now: Date = Date(), close: @escaping () -> Void) {
        self.card = card
        self.cards = cards
        self.close = close
        _draft = State(initialValue: PhoneCardDraft(card, now: now))
    }

    var body: some View {
        NavigationStack {
            SettingsPage(title: M.phoneCardChangeTitle) {
                days
                if card.agreeTo != nil { price }
                if !draft.telling.isEmpty { telling }
                time
            }
            .environment(\.timeZone, card.shopCalendar.timeZone)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(M.cancel, action: close)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(M.done, action: save).disabled(draft.change == nil || cards.changing.contains(card.callId))
                }
            }
        }
        .alert(M.phoneChangeFailed, isPresented: $failed) {}
    }

    private var days: some View {
        ForEach($draft.days) { $day in
            Section {
                DatePicker(M.phoneCardEarliest, selection: $day.earliest, displayedComponents: .hourAndMinute)
                    .accessibilityIdentifier("phone-card-earliest-\(day.id)")
                DatePicker(M.phoneCardLatest, selection: $day.latest, displayedComponents: .hourAndMinute)
                    .accessibilityIdentifier("phone-card-latest-\(day.id)")
                if draft.days.count > 1 {
                    Button(role: .destructive) {
                        draft.days.removeAll { $0.id == day.id }
                    } label: {
                        Text(M.phoneCardDropDay).foregroundStyle(Color.hmDanger)
                    }
                        .accessibilityIdentifier("phone-card-drop-\(day.id)")
                }
            } header: {
                Text(PhoneCardWords(card: card).day(day.date)).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private var price: some View {
        Section {
            LabeledContent {
                TextField(M.phoneCardAsksPrice, value: $draft.mostYenPerPerson, format: .number)
                    .multilineTextAlignment(.trailing)
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                    .accessibilityIdentifier("phone-card-price")
            } label: {
                Text([M.phoneCardMostYen, M.phoneYenUnit].joined(separator: " · ")).foregroundStyle(Color.hmText)
            }
        }
    }

    private var telling: some View {
        Section {
            ForEach($draft.telling) { $one in
                Toggle(isOn: $one.on) {
                    Text("\(one.what) \(one.value)").foregroundStyle(Color.hmText)
                }
                .accessibilityIdentifier("phone-card-tell-\(one.id)")
            }
        } header: {
            Text(M.phoneCardTells).foregroundStyle(Color.hmMuted)
        }
    }

    private var time: some View {
        Section {
            Toggle(M.phoneCardCallNow, isOn: $draft.callsNow)
                .accessibilityIdentifier("phone-card-now")
            if !draft.callsNow {
                DatePicker(M.phoneCardWhen, selection: $draft.callAt, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    .accessibilityIdentifier("phone-card-call-at")
            }
            Stepper(M.phoneCardMostTries(draft.tries), value: $draft.tries, in: 1...card.mostTries)
                .accessibilityIdentifier("phone-card-tries")
        } header: {
            Text(M.phoneCardWhen).foregroundStyle(Color.hmMuted)
        } footer: {
            Text(M.phoneCardOther).foregroundStyle(Color.hmMuted)
        }
    }

    private func save() {
        guard let change = draft.change else { return }
        Task {
            if await cards.change(card, change) { close() } else { failed = true }
        }
    }
}
