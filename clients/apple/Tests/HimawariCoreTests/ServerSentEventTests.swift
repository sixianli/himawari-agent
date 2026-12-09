import Foundation
import Testing
@testable import HimawariCore

@Suite struct ServerSentEventTests {
    @Test func dispatchesOnBlankLineAcrossChunks() {
        var parser = ServerSentEventParser()
        #expect(parser.feed(": connected\n\nid: c_1\nevent: mess").isEmpty)
        let events = parser.feed("age\ndata: {\"a\":1}\n\n")
        #expect(events == [ServerSentEvent(event: "message", data: "{\"a\":1}", id: "c_1")])
    }

    @Test func joinsMultipleDataLinesAndHandlesCRLF() {
        var parser = ServerSentEventParser()
        let events = parser.feed("event: x\r\ndata: one\r\ndata: two\r\n\r\n")
        #expect(events == [ServerSentEvent(event: "x", data: "one\ntwo", id: nil)])
    }

    @Test func crlfSplitAcrossChunksAndBareCarriageReturnsEndLines() {
        var parser = ServerSentEventParser()
        #expect(parser.feed("event: x\r").isEmpty)
        #expect(parser.feed("\ndata: one\r\r").isEmpty)
        #expect(parser.feed("\ndata: two\r\r") == [ServerSentEvent(event: "x", data: "one", id: nil)])
        #expect(parser.feed("\n") == [ServerSentEvent(event: "message", data: "two", id: nil)])
        #expect(parser.feed("data: three\r\rdata: four\n\n") == [ServerSentEvent(event: "message", data: "three", id: nil), ServerSentEvent(event: "message", data: "four", id: nil)])
    }

    @Test func commentsAloneDispatchNothing() {
        var parser = ServerSentEventParser()
        #expect(parser.feed(": ping\n\n: ping\n\n").isEmpty)
    }

    @Test func decodesThreadEventAndSnapshotRequired() throws {
        let data = """
        {"type":"thread.event","payload":{"eventId":"e1","threadId":"t1","revision":2,"cursor":"c9","causationCommandId":"x","eventType":"thread.message.committed","payloadRef":null,"occurredAt":"2026-11-12T00:00:00Z"}}
        """
        let event = DeviceEventDecoder.decode(ServerSentEvent(event: "message", data: data, id: "c9"))
        guard case let .thread(thread)? = event else {
            Issue.record("expected thread event")
            return
        }
        #expect(thread.threadId == "t1")
        #expect(thread.cursor == "c9")
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.snapshot_required", data: "{}", id: nil)) == .resyncRequired)
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "gateway.stream_error", data: "{\"code\":\"IDENTITY_SESSION_INVALID\"}", id: nil)) == .sessionInvalid)
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "gateway.heartbeat", data: "{}", id: nil)) == nil)
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "device.scanned", data: "{}", id: "c10")) == nil)
    }

    @Test func decodesExecutionText() {
        let data = """
        {"type":"thread.execution_text","payload":{"threadId":"t1","runId":"r1","itemId":"i1","offset":4,"text":"大阪","observedAt":"2026-11-12T00:00:00Z"}}
        """
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "message", data: data, id: nil))
            == .executionText(ExecutionText(threadId: "t1", runId: "r1", itemId: "i1", offset: 4, text: "大阪")))
    }

    @Test func keepsWhenTheServerSentHerFirstWord() {
        let data = """
        {"type":"thread.execution_text","payload":{"threadId":"t1","runId":"r1","itemId":"i1","offset":0,"text":"好","emittedAt":"2026-11-26T03:00:01.200Z","observedAt":"2026-11-26T03:00:01.300Z"}}
        """
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "message", data: data, id: nil))
            == .executionText(ExecutionText(threadId: "t1", runId: "r1", itemId: "i1", offset: 0, text: "好", emittedAt: "2026-11-26T03:00:01.200Z")))
    }

    @Test func decodesExecutionStreamEventsNamedByType() {
        let changed = """
        {"type":"thread.execution_changed","payload":{"threadId":"t1","runId":"r1","runRevision":2,"traceSequence":5,"resourceRevision":"x","observedAt":"2026-11-12T00:00:00Z"}}
        """
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.execution_changed", data: changed, id: nil))
            == .executionChanged(threadId: "t1", runId: "r1"))
        let text = """
        {"type":"thread.execution_text","payload":{"threadId":"t1","runId":"r1","itemId":"i1","offset":0,"text":"好","observedAt":"2026-11-12T00:00:00Z"}}
        """
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.execution_text", data: text, id: nil))
            == .executionText(ExecutionText(threadId: "t1", runId: "r1", itemId: "i1", offset: 0, text: "好")))
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.execution_unavailable", data: "{\"code\":\"NOT_FOUND\"}", id: nil)) == .unavailable)
    }

    @Test func decodesWhatAFileHasSoFarApartFromTheAnswer() {
        let written = """
        {"type":"thread.execution_tool_content","payload":{"threadId":"t1","runId":"r1","itemId":"tool:a","offset":6,"text":"<p>","observedAt":"2026-11-12T00:00:00Z"}}
        """
        #expect(DeviceEventDecoder.decode(ServerSentEvent(event: "thread.execution_tool_content", data: written, id: nil))
            == .executionWritten(ExecutionText(threadId: "t1", runId: "r1", itemId: "tool:a", offset: 6, text: "<p>")))
    }

    @Test func aFileBeingWrittenGrowsByItsNewTextAndStartsOverFromAFullCopy() {
        var text = WrittenText(runId: "r1")
        text.apply(offset: 0, "大阪")
        text.apply(offset: 2, "周末")
        #expect(text.text == "大阪周末")
        text.apply(offset: 9, "跳过的")
        #expect(text.text == "大阪周末")
        text.apply(offset: 2, "两日")
        #expect(text.text == "大阪两日")
        text.apply(offset: 0, "重新")
        #expect(text.text == "重新")
    }

    @Test func decodesTheStepsTheServerPushes() throws {
        let data = """
        {"type":"thread.execution_records","payload":{"threadId":"t1","runId":"r1","runRevision":3,"runStatus":"running","afterSequence":4,"traceSequence":6,"records":[{"id":"e5","sequence":5,"itemId":"tool:a","kind":"tool","phase":"started","name":"web_search","text":"","input":"","output":"","activity":"查大阪天气","activityIcon":"cloud","occurredAt":"2026-12-09T00:00:01.250Z"}],"observedAt":"2026-12-09T00:00:02Z"}}
        """
        guard case let .executionRecords(push) = DeviceEventDecoder.decode(ServerSentEvent(event: "thread.execution_records", data: data, id: nil)) else {
            Issue.record("expected pushed steps")
            return
        }
        #expect(push.runId == "r1")
        #expect(push.runStatus == "running")
        #expect(push.afterSequence == 4)
        #expect(push.traceSequence == 6)
        #expect(push.records.map(\.activity) == ["查大阪天气"])
    }
}
