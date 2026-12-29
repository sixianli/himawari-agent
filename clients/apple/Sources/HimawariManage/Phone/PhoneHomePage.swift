import HimawariCore
import HimawariDesign
import SwiftUI

struct PhoneHomePage: View {
    let store: PhoneStore

    var body: some View {
        SettingsPage(title: M.phoneTitle) {
            if let phone = store.phone {
                onAir(phone)
                Section {
                    PhoneFact(title: M.phoneNumber, value: phone.number)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("phone-number")
                }
                Section {
                    NavigationLink(value: HerPage.Page.phoneCalls) {
                        Text(M.phoneCalls).foregroundStyle(Color.hmText)
                    }
                    NavigationLink(value: HerPage.Page.phoneShops) {
                        PhoneFact(title: M.phoneShopsRefusingAi, value: phone.shopsRefusingAi.isEmpty ? "" : phone.shopsRefusingAi.count.formatted())
                    }
                }
                Section {
                    PhoneFact(title: M.phoneSpent, value: M.phoneYen(phone.spentYen))
                        .accessibilityIdentifier("phone-spent")
                    NavigationLink(value: HerPage.Page.phoneLimit) {
                        PhoneFact(title: M.phoneMost, value: M.phoneYen(phone.mostYenAMonth))
                    }
                    .accessibilityIdentifier("phone-most")
                } footer: {
                    Text(M.phoneMostNote).foregroundStyle(Color.hmMuted)
                }
                power(phone)
            } else if store.phase == .failed {
                Section {
                    LoadFailedState(title: M.phoneLoadFailed) { await store.load() }
                }
            }
        }
        .refreshable { await store.load() }
        .task { await store.load() }
        .alert(M.phoneChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    @ViewBuilder
    private func onAir(_ phone: HimawariPhone) -> some View {
        if !phone.onAir.isEmpty {
            Section {
                ForEach(phone.onAir) { call in
                    PhoneOnAirRow(call: call)
                }
            }
        }
    }

    private func power(_ phone: HimawariPhone) -> some View {
        Section {
            Button(role: phone.paused ? nil : .destructive) {
                Task { await store.setPaused(!phone.paused) }
            } label: {
                Text(phone.paused ? M.phoneTurnOn : M.phoneTurnOff)
                    .foregroundStyle(phone.paused ? Color.hmText : Color.hmDanger)
                    .frame(maxWidth: .infinity)
            }
            .disabled(store.changing)
            .accessibilityIdentifier("phone-power")
        } footer: {
            if phone.paused { Text(M.phonePausedNote).foregroundStyle(Color.hmMuted) }
        }
    }
}

private struct PhoneOnAirRow: View {
    let call: HimawariPhone.OnAir
    @Environment(\.openPhoneCall) private var openPhoneCall

    var body: some View {
        if let openPhoneCall {
            Button {
                openPhoneCall(PhoneCallOpening(callId: call.callId, shop: call.shop))
            } label: {
                Text(M.phoneOnAir(call.shop)).foregroundStyle(Color.hmText).frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityIdentifier("phone-on-air")
        } else {
            Text(M.phoneOnAir(call.shop)).foregroundStyle(Color.hmText)
        }
    }
}

struct PhoneLimitPage: View {
    let store: PhoneStore
    let back: () -> Void
    @State private var draft: String
    @FocusState private var focused: Bool

    init(store: PhoneStore, back: @escaping () -> Void) {
        self.store = store
        self.back = back
        _draft = State(initialValue: store.phone.map { String($0.mostYenAMonth) } ?? "")
    }

    var body: some View {
        SettingsPage(title: M.phoneMost) {
            Section {
                LabeledContent {
                    Text(M.phoneYenUnit).foregroundStyle(Color.hmMuted)
                } label: {
                    TextField(M.phoneMost, text: $draft)
                        .foregroundStyle(Color.hmText)
                        #if os(iOS)
                        .keyboardType(.numberPad)
                        #endif
                        .focused($focused)
                        .disabled(store.changing)
                        .onChange(of: draft) { _, value in
                            let kept = Self.kept(value)
                            if kept != value { draft = kept }
                        }
                        .accessibilityIdentifier("phone-limit")
                }
            } footer: {
                Text(M.phoneMostNote).foregroundStyle(Color.hmMuted)
            }
        }
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(M.done, action: save).disabled(store.changing || Int(draft) == nil)
            }
        }
        .onAppear { focused = true }
        .alert(M.phoneChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }

    static func kept(_ typed: String) -> String {
        let digits = typed.compactMap { $0.wholeNumberValue.map(String.init) }.joined()
        guard !digits.isEmpty else { return "" }
        return String(min(Int(digits) ?? PhoneStore.mostYen, PhoneStore.mostYen))
    }

    private func save() {
        guard let yen = Int(draft) else { return }
        Task {
            if await store.setMostYenAMonth(yen) { back() }
        }
    }
}

struct PhoneShopsPage: View {
    let store: PhoneStore

    var body: some View {
        SettingsPage(title: M.phoneShopsRefusingAi) {
            if let shops = store.phone?.shopsRefusingAi, !shops.isEmpty {
                Section {
                    ForEach(shops) { shop in
                        HStack {
                            PhoneRowText(title: shop.shop, detail: shop.shownNumber + " · " + M.phoneRefusedOn(SystemDate.day(shop.refusedAt)))
                            Button(M.phoneAllowAgain) { Task { await store.allow(shop) } }
                                .buttonStyle(.glass)
                                .disabled(store.changing)
                                .accessibilityLabel(M.phoneAllowReason(shop.shop))
                                .accessibilityIdentifier("phone-allow-\(shop.number)")
                        }
                    }
                } footer: {
                    Text(M.phoneShopsNote).foregroundStyle(Color.hmMuted)
                }
            } else {
                Section {
                    EmptyState(title: M.phoneShopsEmpty, systemImage: "phone", detail: M.phoneShopsNote)
                }
            }
        }
        .refreshable { await store.load() }
        .alert(M.phoneChangeFailed, isPresented: Binding(get: { store.failedChange }, set: { store.failedChange = $0 })) {}
    }
}

struct PhoneCallsPage: View {
    let store: PhoneStore
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: M.phoneCalls) {
            if store.calls.isEmpty {
                empty
            } else {
                Section {
                    ForEach(store.calls) { call in
                        NavigationLink(value: HerPage.Page.phoneCall(call.callId)) {
                            PhoneRowText(title: M.phoneWho(call), detail: [M.phoneDirection(call.direction), M.phoneOutcome(call), M.dayAndTime(call.at, now: now())].joined(separator: " · "))
                        }
                        .accessibilityIdentifier("phone-call-\(call.callId)")
                    }
                }
            }
            if store.more != nil {
                Section {
                    Button(M.doneActionsLoadMore) { Task { await store.loadMoreCalls() } }
                        .frame(maxWidth: .infinity)
                        .disabled(store.loadingMore)
                }
            }
        }
        .refreshable { await store.loadCalls() }
        .task { await store.loadCalls() }
    }

    @ViewBuilder
    private var empty: some View {
        switch store.callsPhase {
        case .loading:
            EmptyView()
        case .failed, .unsupported:
            Section {
                LoadFailedState(title: M.phoneLoadFailed) { await store.loadCalls() }
            }
        case .loaded:
            Section {
                EmptyState(title: M.phoneCallsEmpty, systemImage: "phone", detail: M.phoneCallsEmptyDetail)
            }
        }
    }
}

struct PhoneCallPage: View {
    let store: PhoneStore
    let callId: String
    var now: () -> Date = Date.init

    var body: some View {
        SettingsPage(title: title) {
            switch store.record(callId) {
            case .loading:
                EmptyView()
            case .failed:
                Section {
                    LoadFailedState(title: M.phoneCallLoadFailed) { await store.loadRecord(callId) }
                }
            case let .loaded(record):
                facts(record)
                if record.tries.isEmpty {
                    Section {} footer: { Text(M.phoneNoRecording).foregroundStyle(Color.hmMuted) }
                } else {
                    ForEach(Array(record.tries.enumerated()), id: \.offset) { index, attempt in
                        said(attempt, in: record.call, number: record.tries.count > 1 ? index + 1 : nil, last: index == record.tries.count - 1)
                    }
                }
            }
        }
        .refreshable { await store.loadRecord(callId) }
        .task { await store.loadRecord(callId) }
    }

    private var title: String {
        guard case let .loaded(record) = store.record(callId), record.call.direction == .received else { return M.phoneTranscript }
        return M.phoneMessage
    }

    private func facts(_ record: PhoneCallRecord) -> some View {
        SettingsGroup(label: nil) {
            PhoneFact(title: record.call.direction == .placed ? M.phoneCalled : M.phoneCalledBy, value: M.phoneWho(record.call))
            if record.call.shop != nil, let number = record.call.number {
                PhoneFact(title: M.phoneNumber, value: number)
            }
            PhoneFact(title: M.phoneWhen, value: M.dayAndTime(record.call.at, now: now()))
            PhoneFact(title: M.phoneOutcomeLabel, value: M.phoneOutcome(record.call))
            if let asked = record.asked {
                PhoneFact(title: M.phoneCost, value: M.phoneYen(record.call.yen))
                VStack(alignment: .leading, spacing: SL.rowTextGap) {
                    Text(M.phoneTold).foregroundStyle(Color.hmText)
                    ForEach(Array(Self.told(asked).enumerated()), id: \.offset) { _, line in
                        Text(line).foregroundStyle(Color.hmMuted).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    static func told(_ asked: PhoneCallRecord.Asked) -> [String] {
        [asked.bookingName, asked.callbackNumber] + asked.alsoTell.map { "\($0.what) \($0.value)" }
    }

    private func said(_ attempt: PhoneCallRecord.Attempt, in call: PhoneCall, number: Int?, last: Bool) -> some View {
        Section {
            if attempt.said.isEmpty {
                Text(M.phoneNothingSaid).foregroundStyle(Color.hmMuted)
            } else {
                ForEach(Array(attempt.said.enumerated()), id: \.offset) { _, turn in
                    PhoneLine(turn: turn, speaker: M.phoneSpeaker(turn.speaker, in: call)).listRowSeparator(.hidden)
                }
            }
        } header: {
            if let number {
                Text([M.phoneTry(number), M.dayAndTime(attempt.at, now: now()), M.phoneResult(attempt.result)].joined(separator: " · "))
                    .foregroundStyle(Color.hmMuted)
            }
        } footer: {
            if last { Text(M.phoneNoRecording).foregroundStyle(Color.hmMuted) }
        }
    }
}

private struct PhoneRowText: View {
    let title: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: SL.rowTextGap) {
            Text(title).foregroundStyle(Color.hmText)
            Text(detail)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, SL.rowTextGap)
    }
}

private struct PhoneFact: View {
    let title: String
    let value: String

    var body: some View {
        LabeledContent {
            Text(value).foregroundStyle(Color.hmMuted)
        } label: {
            Text(title).foregroundStyle(Color.hmText)
        }
    }
}
