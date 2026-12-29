import Foundation
import Testing
@testable import HimawariCore

@Suite struct ProjectsTests {
    private func answer(_ payload: String) -> Data { Data(#"{"payload":\#(payload)}"#.utf8) }

    private func page(state: String, outcomes: [String]) throws -> ProjectPage {
        let requirements = outcomes.map { #"{"text":"能记一笔","outcome":\#($0),"reason":null,"check":null}"# }.joined(separator: ",")
        return try ProjectPage.decode(answer(#"""
        {"projectId":"project:01","name":"记账网页","state":"\#(state)","updatedAt":"2026-12-22T05:20:00.000Z","threadId":"thread-line-01","program":"web","requirements":[\#(requirements)],"lines":[],"opens":null,
        "versions":[{"number":1,"title":"做记账网页","backTo":null,"createdAt":"2026-12-22T04:52:00.000Z","program":"web","threadId":"thread-line-01"},{"number":2,"title":"加图","backTo":1,"createdAt":"2026-12-22T05:20:00.000Z","program":null,"threadId":"thread-line-01"}],
        "spentMicros":3200000,"orderSpentMicros":3200000,"budgetMicros":null}
        """#))
    }

    @Test func aProjectIsAllMetOnlyWhenItIsDoneAndEveryRequirementWasMet() throws {
        #expect(try page(state: "done", outcomes: [#""met""#, #""met""#]).allMet)
        let lacking = try page(state: "unfinished", outcomes: [#""met""#, #""unmet""#, #""unchecked""#, "null"])
        #expect(!lacking.allMet)
        #expect(lacking.lacking == 3)
        #expect(try !page(state: "working", outcomes: [#""met""#]).allMet)
        #expect(try !page(state: "done", outcomes: []).allMet)
    }

    @Test func listsTheNewestVersionFirst() throws {
        #expect(try page(state: "done", outcomes: []).newestFirst.map(\.number) == [2, 1])
    }

    @Test func aStateFromANewerServerIsNeverShownAsDone() throws {
        #expect(try page(state: "something_new", outcomes: [#""met""#]).allMet == false)
    }

    @Test func readsThePullRequestAndItsChecksAndAServerWithoutThemStillShowsThePage() throws {
        #expect(try page(state: "done", outcomes: []).github == nil)
        let page = try ProjectPage.decode(answer(#"""
        {"projectId":"project:01","name":"记账网页","state":"working","updatedAt":"2026-12-22T05:20:00.000Z","threadId":null,"program":null,"requirements":[],"lines":[{"threadId":"thread-line-02","title":"加图","state":"merging","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"},{"threadId":null,"title":"导出","state":"waiting","after":"加图","repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"},{"threadId":"thread-line-03","title":"深色","state":"waiting_merge","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"}],"opens":{"threadId":"thread-line-01","version":3},"versions":[],
        "github":{"repository":"andy/kakeibo","url":"https://github.com/andy/kakeibo","madeHere":true,"autoMerge":true,"pull":{"number":1,"title":"能记一笔","url":"https://github.com/andy/kakeibo/pull/1","state":"open","checks":"running",
        "items":[{"name":"test","url":"https://github.com/andy/kakeibo/runs/1","state":"passed"},{"name":"preview","url":null,"state":"running"}],"lookedAt":"2026-12-22T05:20:30.000Z","mergeCommit":null}},
        "spentMicros":0,"orderSpentMicros":0,"budgetMicros":null}
        """#))
        #expect(page.lineGroups.map(\.group) == [.needsYou, .working, .merging])
        #expect(page.lineGroups.first?.lines.map(\.title) == ["深色"])
        #expect(page.opens == ProjectOpens(threadId: "thread-line-01", version: 3))
        let found = page.github
        #expect(found?.autoMerge == true)
        #expect(found?.repository == "andy/kakeibo")
        #expect(found?.pull?.state == .open)
        #expect(found?.pull?.count(.passed) == 1)
        #expect(found?.pull?.count(.running) == 1)
        #expect(found?.pull?.items.last?.url == nil)
    }

    @Test func readsThePlanAndSortsTheChecklistByStage() throws {
        #expect(try page(state: "done", outcomes: []).plan == nil)
        let page = try ProjectPage.decode(answer(#"""
        {"projectId":"project:01","name":"任务板","state":"working","updatedAt":"2026-12-22T05:20:00.000Z","threadId":null,"program":null,"requirements":[],"versions":[],"opens":null,
        "lines":[{"threadId":"thread-line-02","title":"邀请","state":"waiting_merge","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"},{"threadId":"thread-line-03","title":"拖动","state":"stuck","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"},{"threadId":null,"title":"手机","state":"waiting","after":"拖动","repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z"}],
        "plan":{"talkThreadId":"thread-led-01","waitsUntil":"2026-12-22T09:00:00.000Z","finalCheck":false,"stages":[{"title":"能登录","state":"passed"},{"title":"一起用","state":"now"},{"title":"以后","state":"something_new"}],
        "checklist":[{"text":"总的","met":false,"stage":null},{"text":"登录","met":true,"stage":0},{"text":"同步","met":false,"stage":1}],"replaced":[{"messageId":"m-1","text":"不登录也能看"}]},
        "files":{"given":[{"artifactId":"a-1","threadId":"t","name":"旧表格.csv","sizeBytes":3}],"made":[]},
        "spentMicros":0,"orderSpentMicros":0,"budgetMicros":null}
        """#))
        let plan = try #require(page.plan)
        #expect(page.files == ProjectFiles(given: [ProjectFiles.File(artifactId: "a-1", name: "旧表格.csv")]))
        #expect(page.files?.isEmpty == false)
        #expect(plan.replaced == [ProjectPlan.Replaced(messageId: "m-1", text: "不登录也能看")])
        #expect(plan.talkThreadId == "thread-led-01")
        #expect(plan.waitsUntil != nil)
        #expect(plan.met == 1)
        #expect(plan.stages.map(\.state) == [.passed, .now, .later])
        #expect(plan.chapters.map(\.title) == ["能登录", "一起用", nil])
        #expect(page.waitingForYou.map(\.title) == ["邀请"])
        #expect(page.underWay.map(\.title) == ["拖动"])
        #expect(page.notStarted.map(\.title) == ["手机"])
        #expect(page.finished.isEmpty)
    }

    @Test func readsWhatOneJobIsDoingAndWhatTheTwoSidesWanted() throws {
        let line = try ProjectLinePage.decode(answer(#"""
        {"projectId":"project:01","threadId":"thread-line-02","title":"首页先看这个月","state":"asking","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z","branch":"himawari/0a1b2c3d/month","requirements":[],"pull":null,
        "conflict":{"theirs":"先看全年","ours":"先看这个月","together":null,"question":"首页先看哪个","choices":["先看全年","先看这个月"]},"fixes":[{"checks":["test"],"fixed":true}],"generatedAt":"2026-12-22T05:21:00.000Z"}
        """#))
        #expect(line.state.group == .needsYou)
        #expect(line.conflict?.choices == ["先看全年", "先看这个月"])
        #expect(line.fixes == [ProjectLinePage.Fix(checks: ["test"], fixed: true)])
        #expect(line.plannedSteps.isEmpty && line.exchanges.isEmpty && !line.changedHands)
    }

    @Test func readsTheStepsOfOneJobAndPutsWhatWasSaidAboutOneThingTogether() throws {
        let line = try ProjectLinePage.decode(answer(#"""
        {"projectId":"project:01","threadId":"thread-line-03","title":"导入","state":"working","after":null,"repairsMain":false,"updatedAt":"2026-12-22T05:20:00.000Z","branch":null,"requirements":[],"pull":null,"conflict":null,"fixes":[],
        "steps":[{"text":"读表格","done":true},{"text":"导附件","done":false},{"text":"跑测试","done":false}],"takenOver":true,
        "letters":[{"from":"导入","to":"周报","about":"时间","text":"按哪个算","at":"2026-12-22T05:20:00.000Z","answered":true},{"from":"周报","to":"导入","about":"格式","text":"多一列","at":"2026-12-22T05:20:30.000Z","answered":false},{"from":"周报","to":"导入","about":"时间","text":"都按 UTC","at":"2026-12-22T05:21:00.000Z","answered":true}],"generatedAt":"2026-12-22T05:21:00.000Z"}
        """#))
        #expect(line.stepNow?.text == "导附件")
        #expect(line.changedHands)
        #expect(line.exchanges.map(\.about) == ["时间", "格式"])
        #expect(line.exchanges.first?.with == "周报")
        #expect(line.exchanges.first?.letters.map(\.text) == ["按哪个算", "都按 UTC"])
    }

    @Test func saysWhoAnswersWhatIsSaidInAJob() {
        #expect([ProjectState.working, .checking, .stuck, .unfinished, .asking, .waitingMerge, .merging].allSatisfy { !$0.isAnsweredByTheCoordinator })
        #expect([ProjectState.notStarted, .waiting, .overBudget, .stopped, .done].allSatisfy { $0.isAnsweredByTheCoordinator })
    }

    @Test func readsTheMainBranchAndAMergeThatDidNotBecomeAVersion() throws {
        let main = try ProjectMainBranch.decode(answer(#"""
        {"projectId":"project:01","repository":"andy/kakeibo","url":"https://github.com/andy/kakeibo","checks":"passed","items":[{"name":"test","url":null,"state":"passed"}],
        "merged":[{"number":3,"title":"改首页","url":"https://github.com/andy/kakeibo/pull/3","version":null,"mergedAt":"2026-12-22T05:12:00.000Z"}],"generatedAt":"2026-12-22T05:21:00.000Z"}
        """#))
        #expect(main.items.first?.state == .passed)
        #expect(main.merged.first?.version == nil)
    }

    @Test func readsThePictureTheCheckTook() throws {
        let proof = try ProjectProof.decode(answer(#"{"text":"能记一笔","outcome":"met","reason":"记了午饭","evidence":[{"kind":"screenshot","title":"browser_take_screenshot","text":null,"images":[{"mediaType":"image/png","data":"iVBORw0KGgo="}]}]}"#))
        #expect(proof.evidence.first?.images.first?.data.starts(with: [0x89, 0x50, 0x4E, 0x47]) == true)
    }

    @Test func readsWhatARunningCommandHasWrittenSoFar() throws {
        let output = try ProjectOutput.decode(answer(#"{"projectId":"project:01","commands":[{"id":"call-1","text":"npm test","output":"✓ 记一笔","state":"running"}],"generatedAt":"2026-12-22T05:21:00.000Z"}"#))
        #expect(output.commands == [ProjectCommand(id: "call-1", text: "npm test", output: "✓ 记一笔", state: .running)])
        #expect(try ProjectOutput.decode(answer(#"{"commands":[]}"#)).commands.isEmpty)
    }

    @Test func readsChangedLinesAndTheFilesOfAFolder() throws {
        let changes = try ProjectChanges.decode(answer(#"{"version":null,"since":1,"files":[{"path":"src/month.ts","previousPath":null,"kind":"lines","added":1,"removed":0,"hunks":[{"oldStart":0,"oldLines":0,"newStart":1,"newLines":1,"lines":[{"change":"added","oldNumber":null,"newNumber":1,"parts":[{"text":"export {}","changed":false}]}]}]}]}"#))
        #expect(changes.files.first?.hunks.first?.lines.first?.text == "export {}")
        let place = try ProjectPlace.decode(answer(#"{"path":"src","kind":"directory","sizeBytes":0,"text":null,"entries":[{"name":"month.ts","directory":false,"sizeBytes":120}]}"#))
        #expect(place.entries.first.map { ProjectPlace.child($0.name, of: place.path) } == "src/month.ts")
        #expect(ProjectPlace.child("README.md", of: "") == "README.md")
    }
}
