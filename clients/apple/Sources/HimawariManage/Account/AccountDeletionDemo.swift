#if DEBUG
import Foundation
import HimawariCore

struct DemoAccountCloser: AccountCloser {
    private static let restoreDays = 7

    func eraseAt() async throws -> String {
        let date = Calendar.current.date(byAdding: .day, value: Self.restoreDays, to: Date()) ?? Date()
        return date.formatted(.iso8601)
    }

    func close(reason: String) async throws -> String {
        try await eraseAt()
    }
}
#endif
