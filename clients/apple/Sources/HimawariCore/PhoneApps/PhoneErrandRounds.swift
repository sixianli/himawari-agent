import Foundation

public enum PhoneErrandRounds {
    public static let atMost = 3
    private static let seenAgain: Set<PhoneErrandEnd> = [.noPictures, .recordingStopped]

    public static func run(
        isolation: isolated (any Actor)? = #isolation,
        time: any PhoneTime,
        lasting: () -> TimeInterval,
        round: (Int, PhoneLookUpReport?) async throws -> PhoneLookUp
    ) async throws -> PhoneLookUpReport {
        let first = try await round(0, nil)
        let deadline = time.now + max(0, lasting())
        var report = await first.run(until: deadline)
        for turn in 1 ..< atMost where seenAgain.contains(report.end) && time.now < deadline {
            do {
                report = try await round(turn, report).run(until: deadline)
                report.rounds = turn + 1
            } catch let over as PhoneErrandOver {
                return over.end == .notShared ? report : report.ended(over.end)
            }
        }
        return report
    }
}
