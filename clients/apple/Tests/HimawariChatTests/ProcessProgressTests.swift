import Foundation
import Testing
@testable import HimawariChat

struct ProcessProgressTests {
    private let start = Date(timeIntervalSinceReferenceDate: 800_000_000)

    @Test func aShortAnswerShowsNoClockAndNoSize() {
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(9)) == nil)
        #expect(ProcessProgress.meta(writtenBytes: 0, since: nil, now: start) == nil)
    }

    @Test func theClockAppearsAfterTenSecondsFromWhenTheRoundStarted() {
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(10)) == "0:10")
        #expect(ProcessProgress.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(83)) == "1:23")
        #expect(ProcessProgress.clock(3725) == "1:02:05")
    }

    @Test func theSizeWrittenGrowsWithTheBytesAndNamesItsUnit() throws {
        #expect(ProcessProgress.size(1) == "1 KB")
        #expect(ProcessProgress.size(12_800) == "13 KB")
        #expect(ProcessProgress.size(1_300_000) == "1.2 MB")
        let meta = try #require(ProcessProgress.meta(writtenBytes: 12_800, since: start, now: start.addingTimeInterval(41)))
        #expect(meta.contains("13 KB"))
        #expect(meta.hasSuffix(" · 0:41"))
    }
}
