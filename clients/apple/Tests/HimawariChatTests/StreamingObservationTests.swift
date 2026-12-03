import Foundation
import HimawariCore
import Observation
import Testing
@testable import HimawariChat

@MainActor
struct StreamingObservationTests {
    private func chunk(_ offset: Int, _ text: String) throws -> ExecutionText {
        let json = #"{"threadId":"t","runId":"r","itemId":"a","offset":\#(offset),"text":"\#(text)"}"#
        return try JSONDecoder().decode(ExecutionText.self, from: Data(json.utf8))
    }

    private func readTranscriptState(_ store: ChatStore) {
        _ = store.showsStreaming(in: "t")
        _ = store.isBusy(in: "t")
        _ = store.awaitsReply(in: "t")
    }

    @Test func moreTextOfAShownReplyDoesNotWakeWhatBuildsTheTranscript() throws {
        let store = ChatStore.demo(DemoChatState())
        var reply = StreamingReply(runId: "r")
        try reply.apply(chunk(0, "ab"))
        store.streaming["t"] = reply
        var woke = false
        withObservationTracking { readTranscriptState(store) } onChange: { woke = true }
        try reply.apply(chunk(2, "cd"))
        store.streaming["t"] = reply
        #expect(!woke)
        #expect(store.streamingText(in: "t") == nil)
    }

    @Test func theFirstTextOfAReplyDoesWakeIt() throws {
        let store = ChatStore.demo(DemoChatState())
        var woke = false
        withObservationTracking { readTranscriptState(store) } onChange: { woke = true }
        var reply = StreamingReply(runId: "r")
        try reply.apply(chunk(0, "ab"))
        store.streaming["t"] = reply
        #expect(woke)
    }
}
