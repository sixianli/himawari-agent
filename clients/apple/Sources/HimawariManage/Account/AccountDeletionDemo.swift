#if DEBUG
import Foundation
import HimawariCore

struct DemoAccountCloser: AccountCloser {
    private static let restoreDays = 7
    private static let lockedBackupDays = 30

    func plan() async throws -> AccountErasePlan {
        AccountErasePlan(eraseAt: Self.after(days: Self.restoreDays), lockedBackupsGoneAt: Self.after(days: Self.restoreDays + Self.lockedBackupDays))
    }

    private static func after(days: Int) -> String {
        (Calendar.current.date(byAdding: .day, value: days, to: Date()) ?? Date()).formatted(.iso8601)
    }

    func close(reason: String) async throws -> String {
        try await plan().eraseAt
    }
}
#endif
