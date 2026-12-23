import XCTest

final class WaitBudgetTests: XCTestCase {
    private func allowed(_ timeout: TimeInterval, queries: [TimeInterval]) -> TimeInterval {
        var budget = WaitBudget(timeout: timeout)
        for seconds in queries { budget.excludeIfStalled(seconds) }
        return budget.allowed
    }

    func testTheTwoStalledRunsOf20261221WaitLongEnoughForTheAnswer() {
        XCTAssertGreaterThan(allowed(90, queries: [13, 4, 61]), 120, "run 50906233526: the search ended 115 seconds after the wait began")
        XCTAssertGreaterThan(allowed(90, queries: [3.1, 17, 16, 35, 3.1, 4, 3.1]), 130, "run 50907577961: the search button was pressed 105 seconds after the wait began")
    }

    func testQuickQueriesDoNotLengthenTheWait() {
        XCTAssertEqual(allowed(20, queries: Array(repeating: 1.2, count: 40)), 20)
    }

    func testAStalledMachineAtMostDoublesTheWait() {
        XCTAssertEqual(allowed(20, queries: [61, 61, 61]), 40)
    }
}
