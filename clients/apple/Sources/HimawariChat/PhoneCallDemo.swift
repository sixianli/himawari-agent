#if DEBUG
import Foundation
import HimawariCore
import SwiftUI

public enum PhoneCallDemo {
    public enum Scene: Sendable {
        case talking
        case question
        case speaking
    }

    private static let opened = Date()

    @MainActor
    public static func view(_ scene: Scene) -> some View {
        let clock = opened
        let door = door(scene, at: clock)
        return PhoneCallScreen(
            model: PhoneLiveModel(opening: PhoneCallOpening(callId: "demo", shop: "鮨みなと"), actions: door.actions, gear: door.gear()),
            clock: clock
        ) {}
    }

    @MainActor
    public static func door(_ scene: Scene, at clock: Date = Date()) -> PhoneCallDoor {
        let line = PhoneCallDemoLine(scene, at: clock)
        return PhoneCallDoor(
            actions: PhoneLiveActions(
                connect: { _ in line },
                isOver: { _ in false },
                answer: { _, _, _ in line.answered() },
                hangUp: { _ in }
            )
        ) { PhoneCallDemoGear() }
    }

    fileprivate static let said = [
        PhoneTurn(speaker: .shop, words: "はい、鮨みなとです。", meaning: "您好，鮨みなと。"),
        PhoneTurn(speaker: .himawari, words: "お忙しいところ失礼します。私は林の代わりにお電話しているAIの電話係です。会話は文字で記録しています。一月十六日の土曜日、十九時から二名で予約できますか。", meaning: "打扰了。我是替林打电话的 AI，会话会用文字记录。1 月 16 日周六 19 点，两位，能订吗？"),
        PhoneTurn(speaker: .shop, words: "その日は二十時半しか空いておりません。", meaning: "那天只剩 20 点半了。"),
    ]
}

private final class PhoneCallDemoLine: PhoneLiveChannel, @unchecked Sendable {
    private let events: AsyncStream<PhoneLiveEvent>
    private let feed: AsyncStream<PhoneLiveEvent>.Continuation
    private let since: Date
    private let lock = NSLock()
    private var said = PhoneCallDemo.said

    init(_ scene: PhoneCallDemo.Scene, at clock: Date) {
        since = clock.addingTimeInterval(-34)
        (events, feed) = AsyncStream.makeStream()
        switch scene {
        case .talking: tell()
        case .question: tell(question: .init(id: "question", answerBy: clock.addingTimeInterval(20), offer: PhoneOffer(date: "2027-01-16", time: "20:30", people: 2)))
        case .speaking: tell(owner: .yes)
        }
    }

    func answered() { tell() }

    func send(_ command: PhoneLiveCommand) async throws {
        switch command {
        case .listen: break
        case let .write(note):
            lock.withLock { said.append(PhoneTurn(speaker: .ownerNote, words: note)) }
            tell()
        case let .takeOver(on): tell(owner: on ? .yes : .no)
        }
    }

    func send(voice: Data) async throws {}

    func receive() async throws -> PhoneLiveEvent? {
        for await event in events { return event }
        return nil
    }

    func close() { feed.finish() }

    private func tell(question: PhoneLiveCall.Question? = nil, owner: PhoneLiveCall.OwnerOnLine = .no) {
        let said = lock.withLock { self.said }
        feed.yield(.call(PhoneLiveCall(callId: "demo", shop: "鮨みなと", talkingSince: since, said: said, question: question, ownerOnLine: owner)))
    }
}

private final class PhoneCallDemoGear: PhoneLiveGear {
    func play(_ voice: PhoneLiveEvent.Voice, _ sound: Data) {}
    func hush() {}
    func openMicrophone(_ captured: @escaping @Sendable (Data) -> Void) async throws {}
    func closeMicrophone() async {}
    func close() async {}
}
#endif
