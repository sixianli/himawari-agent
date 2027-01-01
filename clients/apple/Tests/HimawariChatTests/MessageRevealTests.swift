import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct MessageRevealTests {
    @Test func onlyAMessageStillInTheThreadCanBeRevealedAndEachRevealIsANewRequest() {
        let store = ChatStore.demo(DemoChatFixtures.longConversation())
        let thread = DemoChatFixtures.osakaThreadId
        #expect(store.canReveal(messageId: "q2", in: thread))
        #expect(!store.canReveal(messageId: "gone", in: thread))
        #expect(!store.canReveal(messageId: "q2", in: "thread-other"))
        #expect(store.revealRequest == nil)
        store.reveal(messageId: "q2", in: thread)
        let first = store.revealRequest
        #expect(first?.messageId == "q2")
        #expect(first?.threadId == thread)
        store.reveal(messageId: "q2", in: thread)
        #expect(store.revealRequest != first)
    }

    @Test func aChatThatOpensAfterTheRevealStillFindsItOnceAndThenItIsGone() {
        let store = ChatStore.demo(DemoChatFixtures.longConversation())
        let thread = DemoChatFixtures.osakaThreadId
        #expect(store.pendingReveal == nil)
        store.reveal(messageId: "q2", in: thread)
        let request = store.revealRequest
        #expect(store.pendingReveal == request)
        store.reveal(messageId: "q2", in: thread)
        if let request { store.revealShown(request) }
        #expect(store.pendingReveal == store.revealRequest)
        if let latest = store.revealRequest { store.revealShown(latest) }
        #expect(store.pendingReveal == nil)
        #expect(store.revealRequest != nil)
    }

    @Test func aFileLeadsBackToTheMessageThatShowsItAndNowhereWhenNoMessageDoes() throws {
        let store = ChatStore.demo(DemoChatFixtures.changedFile())
        let thread = DemoChatFixtures.osakaThreadId
        let shown = try #require(store.messages(in: thread).first { !$0.files.isEmpty })
        let file = try #require(shown.files.first)
        #expect(store.messageId(showingFile: file.fileId, in: thread) == shown.messageId)
        #expect(store.messageId(showingFile: "thread-artifact:gone", in: thread) == nil)
        #expect(store.messageId(showingFile: file.fileId, in: "thread-other") == nil)
    }
}

@MainActor
struct PushedWordsTests {
    private let thread = DemoChatFixtures.osakaThreadId

    @Test func wordsAlreadyInTheChatAreShownAtOnce() async {
        let store = ChatStore.demo(DemoChatFixtures.longConversation())
        await store.bringUp(.message("q2"), in: thread, wait: { _ in Issue.record("waited") })
        #expect(store.revealRequest?.messageId == "q2")
        #expect(store.revealRequest?.threadId == thread)
    }

    @Test func wordsThatNeverArriveLeaveTheChatWhereItIs() async {
        struct Stop: Error {}
        let store = ChatStore.demo(DemoChatFixtures.longConversation())
        var waits = 0
        await store.bringUp(.message("gone"), in: thread, wait: { _ in
            waits += 1
            if waits == 3 { throw Stop() }
        })
        #expect(store.revealRequest == nil)
    }

    @Test func aRoundLeadsToWhatWasSaidInIt() async throws {
        let store = ChatStore.demo(DemoChatFixtures.longConversation())
        let said = try #require(store.messages(in: thread).last { $0.role == .agent && $0.runId != nil })
        let runId = try #require(said.runId)
        await store.bringUp(.run(runId), in: thread, wait: { _ in Issue.record("waited") })
        #expect(store.revealRequest?.messageId == said.messageId)
    }
}
