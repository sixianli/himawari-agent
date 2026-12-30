#if os(macOS)
import HimawariCore
import HimawariDesign
import SwiftUI

struct MacPhonePage: View {
    enum Row: Hashable {
        case number
        case call(String)
        case shop(String)
    }

    let store: PhoneStore
    private let now: () -> Date = Date.init
    @State private var selection: Row?
    @State private var editingLimit = false
    @State private var copied = false
    @Environment(\.openPhoneCall) private var openPhoneCall

    init(store: PhoneStore, opens: Row? = nil) {
        self.store = store
        _selection = State(initialValue: opens)
    }

    private var shops: [HimawariPhone.ShopRefusingAi] { store.phone?.shopsRefusingAi ?? [] }

    private var rows: [Row] {
        guard store.phone != nil else { return [] }
        return [.number] + store.calls.map { .call($0.callId) } + shops.map { .shop($0.number) }
    }

    var body: some View {
        ListAndDetail(rows, selection: $selection) {
            if let phone = store.phone {
                ListedRow(Row.number) {
                    ListedTitle(phone.number, detail: phone.onAir.first.map { M.phoneOnAir($0.shop) } ?? (phone.paused ? M.phoneOff : nil))
                }
                calls
                refusing
            }
        } detail: { row in
            switch row {
            case .number:
                if let phone = store.phone { number(phone) }
            case .call(let id):
                call(id)
                    .task { await store.loadRecord(id) }
            case .shop(let number):
                if let shop = shops.first(where: { $0.number == number }) { self.shop(shop) }
            }
        } nothing: {
            nothing
        }
        .task { await load() }
        .onChange(of: selection) { editingLimit = false }
        .alert(M.phoneChangeFailed, isPresented: Binding(get: { store.failedChange && !editingLimit }, set: { store.failedChange = $0 })) {}
    }

    private func load() async {
        await store.load()
        await store.loadCalls()
    }

    @ViewBuilder
    private var nothing: some View {
        if store.phase == .loading {
            LoadingState()
        } else {
            LoadFailedState(title: M.phoneLoadFailed) { await load() }
        }
    }

    private var calls: some View {
        Section {
            ForEach(store.calls) { call in
                ListedRow(Row.call(call.callId)) {
                    ListedTitle(M.phoneWho(call), detail: [M.phoneDirection(call.direction), M.phoneOutcome(call), M.dayAndTime(call.at, now: now())].joined(separator: " · "))
                }
            }
            if store.calls.isEmpty { noCalls }
            if store.more != nil {
                Button(M.doneActionsLoadMore) { Task { await store.loadMoreCalls() } }
                    .disabled(store.loadingMore)
            }
        } header: {
            ListedHeader(M.phoneCalls)
        }
    }

    @ViewBuilder
    private var noCalls: some View {
        switch store.callsPhase {
        case .loading:
            EmptyView()
        case .loaded:
            note(M.phoneCallsEmpty).padding(.horizontal, DesignTokens.Size.rowGap)
        case .failed, .unsupported:
            Button(M.phoneLoadFailed) { Task { await store.loadCalls() } }
        }
    }

    @ViewBuilder
    private var refusing: some View {
        if !shops.isEmpty {
            Section {
                ForEach(shops) { shop in
                    ListedRow(Row.shop(shop.number)) { ListedTitle(shop.shop, detail: shop.shownNumber) }
                }
            } header: {
                ListedHeader(M.phoneShopsRefusingAi)
            }
        }
    }

    @ViewBuilder
    private func number(_ phone: HimawariPhone) -> some View {
        if editingLimit {
            PaneStack(close: { editingLimit = false }) { PhoneLimitPage(store: store) { editingLimit = false } }
        } else {
            DetailPane(phone.number, note: phone.paused ? M.phonePausedNote : nil) {
                if let openPhoneCall, !phone.onAir.isEmpty {
                    DetailButtons {
                        ForEach(phone.onAir) { call in
                            Button(M.phoneOnAir(call.shop)) { openPhoneCall(PhoneCallOpening(callId: call.callId, shop: call.shop)) }
                                .prominentButton(.bordered)
                                .accessibilityIdentifier("phone-on-air")
                        }
                    }
                }
                DetailRows {
                    DetailRow(M.phoneSpent, M.phoneYen(phone.spentYen))
                    DetailRow(M.phoneMost, M.phoneYen(phone.mostYenAMonth))
                }
                DetailButtons {
                    Button(copied ? M.mailboxCopied : M.phoneCopyNumber) {
                        SystemCopy.write(phone.number)
                        copied = true
                    }
                    Button(M.phoneMostChange) { editingLimit = true }
                        .accessibilityIdentifier("phone-most")
                    Button(role: phone.paused ? nil : .destructive) {
                        Task { await store.setPaused(!phone.paused) }
                    } label: {
                        Text(phone.paused ? M.phoneTurnOn : M.phoneTurnOff)
                            .foregroundStyle(phone.paused ? Color.hmText : Color.hmDanger)
                    }
                    .disabled(store.changing)
                    .accessibilityIdentifier("phone-power")
                }
                note(M.phoneMostNote)
            }
        }
    }

    private func shop(_ shop: HimawariPhone.ShopRefusingAi) -> some View {
        DetailPane(shop.shop, note: M.phoneShopsNote) {
            DetailRows {
                DetailRow(M.phoneNumber, shop.shownNumber)
                DetailRow(M.phoneWhen, M.phoneRefusedOn(SystemDate.day(shop.refusedAt)))
            }
            DetailButtons {
                Button(M.phoneAllowAgain) { Task { await store.allow(shop) } }
                    .disabled(store.changing)
                    .accessibilityLabel(M.phoneAllowReason(shop.shop))
                    .accessibilityIdentifier("phone-allow-\(shop.number)")
            }
        }
    }

    @ViewBuilder
    private func call(_ id: String) -> some View {
        switch store.record(id) {
        case .loading:
            LoadingState()
        case .failed:
            LoadFailedState(title: M.phoneCallLoadFailed) { await store.loadRecord(id) }
        case .loaded(let record):
            DetailPane(M.phoneWho(record.call), note: M.dayAndTime(record.call.at, now: now())) {
                facts(record)
                ForEach(Array(record.tries.enumerated()), id: \.offset) { index, attempt in
                    said(attempt, in: record.call, number: record.tries.count > 1 ? index + 1 : nil)
                }
                note(M.phoneNoRecording)
            }
        }
    }

    private func facts(_ record: PhoneCallRecord) -> some View {
        DetailRows {
            if record.call.shop != nil, let number = record.call.number {
                DetailRow(M.phoneNumber, number)
            }
            DetailRow(M.phoneOutcomeLabel, [M.phoneDirection(record.call.direction), M.phoneOutcome(record.call)].joined(separator: " · "))
            if let asked = record.asked {
                DetailRow(M.phoneCost, M.phoneYen(record.call.yen))
                DetailRow(M.phoneTold, PhoneCallPage.told(asked).joined(separator: "\n"))
            }
        }
    }

    @ViewBuilder
    private func said(_ attempt: PhoneCallRecord.Attempt, in call: PhoneCall, number: Int?) -> some View {
        if let number {
            note([M.phoneTry(number), M.dayAndTime(attempt.at, now: now()), M.phoneResult(attempt.result)].joined(separator: " · "))
        }
        if attempt.said.isEmpty {
            note(M.phoneNothingSaid)
        } else {
            ForEach(Array(attempt.said.enumerated()), id: \.offset) { _, turn in
                PhoneLine(turn: turn, speaker: M.phoneSpeaker(turn.speaker, in: call))
                    .hmType(DesignTokens.TypeScale.bubble)
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.secondary)
            .foregroundStyle(Color.hmMuted)
    }
}
#endif
