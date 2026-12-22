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
