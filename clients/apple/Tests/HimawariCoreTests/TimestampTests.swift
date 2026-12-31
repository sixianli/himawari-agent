import Foundation
import Testing
@testable import HimawariCore

@Suite("时间文字只用一套读法")
struct TimestampTests {
    @Test("带毫秒、不带毫秒、带时区的写法都读成同一刻", arguments: [
        ("2026-12-30T00:00:12.345Z", 1_798_588_812.345),
        ("2026-12-30T00:00:12Z", 1_798_588_812.0),
        ("2026-12-30T09:00:12+09:00", 1_798_588_812.0),
        ("2026-12-30T09:00:12.345+09:00", 1_798_588_812.345),
    ])
    func reads(text: String, seconds: Double) throws {
        let date = try #require(Timestamp.parse(text))
        #expect(abs(date.timeIntervalSince1970 - seconds) < 0.000_01)
    }

    @Test("不是完整时间的文字读不出来", arguments: ["", "nope", "2026-12-30", "2026-12-30T00:00:12", "2026-13-30T00:00:12Z"])
    func refuses(text: String) {
        #expect(Timestamp.parse(text) == nil)
    }
}
