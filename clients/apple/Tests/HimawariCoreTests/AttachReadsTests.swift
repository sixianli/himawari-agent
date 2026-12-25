import Foundation
import HimawariCore
import Synchronization
import Testing

@Suite struct AttachReadsTests {
    private struct Unreadable: Error {}

    private func attachment(_ name: String) -> ChatAttachment {
        ChatAttachment(id: name, name: name, content: .place(SharedPlace(latitude: 0, longitude: 0, accuracy: 1, address: nil)))
    }

    @Test func whatWasPickedKeepsItsOrderEvenWhenTheFirstOneIsSlow() async {
        let outcome = await AttachReads.all([40, 20, 0]) { delay in
            try await Task.sleep(for: .milliseconds(delay))
            return attachment("\(delay)")
        }
        #expect(outcome.read.map(\.name) == ["40", "20", "0"])
        #expect(outcome.failures.isEmpty)
    }

    @Test func oneThatCannotBeReadIsReportedAndTheOthersStillArrive() async {
        let outcome = await AttachReads.all(["a", "broken", "c"]) { name in
            if name == "broken" { throw Unreadable() }
            return attachment(name)
        }
        #expect(outcome.read.map(\.name) == ["a", "c"])
        #expect(outcome.failures.count == 1)
        #expect(outcome.failures.first is Unreadable)
    }

    @Test func aLongSelectionIsReadAFewAtATime() async {
        let running = Mutex((now: 0, most: 0))
        let outcome = await AttachReads.all(Array(0..<10)) { number in
            running.withLock { $0.now += 1; $0.most = max($0.most, $0.now) }
            try await Task.sleep(for: .milliseconds(5))
            running.withLock { $0.now -= 1 }
            return attachment("\(number)")
        }
        #expect(outcome.read.count == 10)
        #expect(running.withLock { $0.most } <= AttachReads.atOnce)
    }

    @Test func nothingPickedIsNothingRead() async {
        let outcome = await AttachReads.all([String]()) { attachment($0) }
        #expect(outcome.read.isEmpty)
        #expect(outcome.failures.isEmpty)
    }

    @MainActor
    @Test func theScreenKeepsRunningWhileThePhotosAreRead() async {
        let onMain = Mutex(false)
        _ = await AttachReads.all([1]) { number in
            onMain.withLock { $0 = Thread.isMainThread }
            return attachment("\(number)")
        }
        #expect(onMain.withLock { $0 } == false)
    }
}
