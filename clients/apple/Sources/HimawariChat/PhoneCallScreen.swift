import HimawariCore
import HimawariDesign
import SwiftUI

struct PhoneCallScreen: View {
    @State private var model: PhoneLiveModel
    @State private var note = ""
    @FocusState private var writing: Bool
    @Environment(\.dynamicTypeSize) private var textSize
    private let clock: Date?
    private let close: () -> Void

    private static let bottom = "phone.live.bottom"
    private static let stay = Duration.seconds(2)

    init(model: PhoneLiveModel, clock: Date? = nil, close: @escaping () -> Void) {
        _model = State(initialValue: model)
        self.clock = clock
        self.close = close
    }

    var body: some View {
        NavigationStack {
            words
                .pageBackground()
                .safeAreaInset(edge: .bottom) {
                    if model.phase != .over { controls }
                }
                .navigationTitle(model.shop)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(L.text("phone.live.close"), systemImage: "chevron.down", action: close)
                            .accessibilityIdentifier("phone.live.close")
                    }
                }
        }
        .task {
            await model.run()
            guard model.phase == .over, !Task.isCancelled else { return }
            try? await Task.sleep(for: Self.stay)
            if !Task.isCancelled { close() }
        }
        .onDisappear { model.leave() }
        .alert(model.notice.map(PhoneCallWords.notice) ?? "", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {}
    }

    private var words: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap) {
                    status
                    ForEach(Array((model.call?.said ?? []).enumerated()), id: \.offset) { _, turn in
                        PhoneLine(turn: turn, speaker: PhoneCallWords.speaker(turn.speaker))
                    }
                    if textSize.isAccessibilitySize { asked }
                    Color.clear.frame(height: DesignTokens.Chat.backgroundRowLineGap).id(Self.bottom).accessibilityHidden(true)
                }
                .padding(.horizontal, DesignTokens.Size.pagePaddingX)
                .padding(.vertical, DesignTokens.Chat.answerBlockGap)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: model.call?.said) { withAnimation { reader.scrollTo(Self.bottom, anchor: .bottom) } }
            .onChange(of: model.question) { if textSize.isAccessibilitySize { withAnimation { reader.scrollTo(Self.bottom, anchor: .bottom) } } }
        }
    }

    private func elapsed(since start: Date) -> Text {
        guard let clock else { return Text(timerInterval: start...Date.distantFuture, countsDown: false) }
        return Text(Duration.seconds(clock.timeIntervalSince(start).rounded()).formatted(.time(pattern: .minuteSecond)))
    }

    private var status: some View {
        HStack(spacing: DesignTokens.Chat.backgroundRowLineGap) {
            Text(statusWords)
            if model.phase == .live, let since = model.call?.talkingSince {
                elapsed(since: since).monospacedDigit()
            }
        }
        .hmType(DesignTokens.TypeScale.caption)
        .foregroundStyle(Color.hmMuted)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("phone.live.status")
    }

    private var statusWords: String {
        switch model.phase {
        case .connecting: L.text("phone.live.connecting")
        case .live: PhoneCallWords.stage(model.call?.stage ?? .gettingReady)
        case .over: L.text("phone.live.over")
        }
    }

    private var controls: some View {
        VStack(spacing: DesignTokens.Chat.answerBlockGap) {
            if !textSize.isAccessibilitySize { asked }
            if let owner = PhoneCallWords.owner(model.call?.ownerOnLine ?? .no, takingOver: model.takingOver) {
                Text(owner)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("phone.live.owner")
            } else {
                writer
            }
            buttons
        }
        .padding(.horizontal, DesignTokens.Size.pagePaddingX)
        .padding(.vertical, DesignTokens.Chat.answerBlockGap)
        .disabled(model.phase != .live)
    }

    @ViewBuilder
    private var asked: some View {
        if let question = model.question {
            PhoneQuestionCard(question: question, clock: clock) { yes in Task { await model.answer(yes) } }
                .disabled(model.phase != .live)
        }
    }

    private var hasNote: Bool { !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private var writer: some View {
        HStack(spacing: DesignTokens.Chat.answerBlockGap) {
            TextField(L.text("phone.live.tell"), text: $note, axis: .vertical)
                .lineLimit(1...3)
                .textFieldStyle(.plain)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .padding(.horizontal, DesignTokens.Chat.answerBlockGap)
                .padding(.vertical, DesignTokens.Size.composerPadding)
                .frame(minHeight: DesignTokens.Size.minTapTarget)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.inputRadius, style: .continuous))
                .submitLabel(.send)
                .focused($writing)
                .onSubmit(send)
                .onChange(of: note) { _, value in
                    if value.contains("\n") {
                        note = value.replacingOccurrences(of: "\n", with: "")
                        send()
                    } else if value.count > PhoneLiveCommand.noteLimit {
                        note = String(value.prefix(PhoneLiveCommand.noteLimit))
                    }
                }
                .accessibilityIdentifier("phone.live.note")
            if hasNote || !textSize.isAccessibilitySize {
                Button(L.text("phone.live.send"), action: send)
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .disabled(!hasNote)
                    .accessibilityIdentifier("phone.live.send")
            }
        }
    }

    private var buttonLayout: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: DesignTokens.Chat.answerBlockGap))
            : AnyLayout(HStackLayout(spacing: DesignTokens.Chat.answerBlockGap))
    }

    private var faceLayout: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(HStackLayout(spacing: DesignTokens.Chat.answerBlockGap))
            : AnyLayout(VStackLayout(spacing: DesignTokens.Chat.backgroundRowLineGap))
    }

    private var buttons: some View {
        buttonLayout {
            if !(writing && textSize.isAccessibilitySize) {
                ServerSwitch(isOn: model.listening, change: { await model.setListening($0) }) {
                    face(model.listening ? .volume : .volumeOff, L.text("phone.live.sound"))
                }
                .toggleStyle(.button)
                .accessibilityIdentifier("phone.live.sound")
                Button {
                    writing = false
                    Task { await model.setTakingOver(!model.takingOver) }
                } label: {
                    face(.microphone, model.takingOver ? L.text("phone.live.handBack") : L.text("phone.live.speak"))
                }
                .disabled(!model.takingOver && model.call?.ownerOnLine != .no)
                .accessibilityIdentifier("phone.live.speak")
            }
            Button(role: .destructive) {
                Task { await model.hangUp() }
            } label: {
                face(.phoneOff, L.text("phone.live.hangUp")).foregroundStyle(Color.hmDangerOnGlass)
            }
            .disabled(model.hangingUp)
            .accessibilityIdentifier("phone.live.hangup")
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.roundedRectangle)
        .controlSize(.large)
    }

    private func face(_ icon: IconName, _ words: String) -> some View {
        faceLayout {
            Icon(icon, size: DesignTokens.IconSize.listRow)
            Text(words)
                .hmType(DesignTokens.TypeScale.caption)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }

    private func send() {
        let words = note
        Task {
            if await model.write(words) { note = "" }
        }
    }
}

private struct PhoneQuestionCard: View {
    let question: PhoneLiveCall.Question
    let clock: Date?
    let answer: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap) {
            Text(L.format("phone.live.ask", PhoneCallWords.offer(question.offer)))
                .hmType(DesignTokens.TypeScale.navTitle)
                .foregroundStyle(Color.hmText)
                .accessibilityIdentifier("phone.live.question")
            TimelineView(.periodic(from: .now, by: 1)) { moment in
                Text(L.format("phone.live.ask.wait", max(0, Int(question.answerBy.timeIntervalSince(clock ?? moment.date).rounded(.up)))))
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .monospacedDigit()
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DesignTokens.Chat.answerBlockGap) { choices }
                VStack(spacing: DesignTokens.Chat.answerBlockGap) { choices }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .himawariCard(padding: EdgeInsets(top: 18, leading: 20, bottom: 18, trailing: 20))
    }

    @ViewBuilder
    private var choices: some View {
        Button { answer(false) } label: { Text(L.text("phone.live.ask.no")).frame(maxWidth: .infinity) }
            .prominentButton(.secondary)
            .accessibilityIdentifier("phone.live.no")
        Button { answer(true) } label: { Text(L.format("phone.live.ask.yes", question.offer.time)).frame(maxWidth: .infinity) }
            .prominentButton()
            .accessibilityIdentifier("phone.live.yes")
    }
}

public struct PhoneCallDoor {
    let actions: PhoneLiveActions
    let gear: @MainActor () -> PhoneLiveGear

    public init(actions: PhoneLiveActions, gear: @escaping @MainActor () -> PhoneLiveGear) {
        self.actions = actions
        self.gear = gear
    }
}

private struct PhoneCallDoorway: ViewModifier {
    let door: PhoneCallDoor?
    let fromLinks: (() -> Void)?
    @State private var opened: PhoneCallOpening?

    func body(content: Content) -> some View {
        if let door {
            content
                .environment(\.openPhoneCall) { opened = $0 }
                .onOpenURL { url in
                    guard let fromLinks, let opening = PhoneCallLink.opening(in: url) else { return }
                    fromLinks()
                    opened = opening
                }
                #if os(iOS)
                .fullScreenCover(item: $opened) { screen($0, door) }
                #else
                .sheet(item: $opened) { screen($0, door) }
                #endif
        } else {
            content
        }
    }

    private func screen(_ opening: PhoneCallOpening, _ door: PhoneCallDoor) -> some View {
        PhoneCallScreen(model: PhoneLiveModel(opening: opening, actions: door.actions, gear: door.gear())) { opened = nil }
    }
}

extension View {
    public func opensPhoneCalls(_ door: PhoneCallDoor?, fromLinks: (() -> Void)? = nil) -> some View {
        modifier(PhoneCallDoorway(door: door, fromLinks: fromLinks))
    }
}
