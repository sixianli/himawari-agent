import Foundation
import HimawariCore
@testable import HimawariManage
import XCTest

@MainActor
final class ProjectRunningTests: XCTestCase {
    private actor Looks {
        private var views: [ProjectProgramView]
        private(set) var asked = 0

        init(_ views: [ProjectProgramView]) { self.views = views }

        func next() -> ProjectProgramView {
            asked += 1
            return views.count > 1 ? views.removeFirst() : views[0]
        }
    }

    private actor Asked {
        private(set) var versions: [Int?] = []
        func add(_ version: Int?) { versions.append(version) }
    }

    private struct Quiet: ProjectProgramConnection {
        func send(_ data: Data) async throws {}
        func receive() async throws -> Data? { nil }
        func close() {}
    }

    private func view(_ state: ProjectProgram.State, log: String? = nil) throws -> ProjectProgramView {
        let url = try XCTUnwrap(URL(string: "http://localhost:47311"))
        return ProjectProgramView(state: .known, programs: [ProjectProgram(name: "web", url: url, state: state, log: log)])
    }

    private func model(_ views: [ProjectProgramView]) -> (ProjectRunningModel, Looks) {
        let looks = Looks(views)
        let access = ProjectProgramAccess(
            look: { _, _ in await looks.next() },
            open: { _, _ in await looks.next() },
            connect: { _, _ in Quiet() }
        )
        return (ProjectRunningModel(threadId: "thread:1", access: access, pause: {}), looks)
    }

    func testAProgramThatIsStillStartingIsWaitedForAndThenOpened() async throws {
        let (model, looks) = model([try view(.starting), try view(.starting), try view(.ready)])
        await model.open()
        XCTAssertEqual(model.shown, .open(try XCTUnwrap(URL(string: "http://localhost:47311"))))
        XCTAssertEqual(model.dataStore?.isPersistent, false)
        let asked = await looks.asked
        XCTAssertEqual(asked, 3)
        await model.returned()
        XCTAssertEqual(model.shown, .open(try XCTUnwrap(URL(string: "http://localhost:47311"))))
        await model.close()
        XCTAssertNil(model.dataStore)
    }

    func testTheFirstProgramIsThePageAndTheOthersKeepTheirOwnPorts() throws {
        func program(_ url: String) throws -> ProjectProgram {
            ProjectProgram(name: url, url: try XCTUnwrap(URL(string: url)), state: .ready)
        }
        let ports = try XCTUnwrap(ProjectProgramPorts([try program("http://localhost:5173"), try program("http://localhost:8000"), try program("http://localhost")]))
        XCTAssertEqual(ports.page, 5173)
        XCTAssertEqual(ports.others, [8000, 80])
        XCTAssertEqual(ports.address(at: 5173).absoluteString, "http://localhost:5173")
        XCTAssertEqual(ports.address(at: 60001).absoluteString, "http://localhost:60001")
        XCTAssertNil(ProjectProgramPorts([]))
    }

    func testAnOlderVersionIsAskedForByItsNumberAndNeverSwappedForTheCurrentOne() async throws {
        let asked = Asked()
        let ready = try view(.starting)
        let done = try view(.ready)
        let access = ProjectProgramAccess(
            look: { _, version in await asked.add(version); return done },
            open: { _, version in await asked.add(version); return ready },
            connect: { _, _ in Quiet() }
        )
        await ProjectRunningModel(threadId: "thread:1", version: 2, access: access, pause: {}).open()
        let versions = await asked.versions
        XCTAssertEqual(versions, [2, 2])
    }

    func testAProgramThatDidNotStartShowsItsLogAndOpensNothing() async throws {
        let (model, _) = model([try view(.failed, log: "missing module")])
        await model.open()
        XCTAssertEqual(model.shown, .broken(log: "missing module"))
        XCTAssertNil(model.dataStore)
    }

    func testAProjectBeingCheckedSaysSoInsteadOfOpening() async throws {
        let (model, _) = model([ProjectProgramView(state: .checking, programs: [])])
        await model.open()
        XCTAssertEqual(model.shown, .told(M.projectChecking))
        XCTAssertNil(model.dataStore)
    }

    func testAnUnreachableComputerIsNotShownAsRunning() async {
        let model = ProjectRunningModel(threadId: "thread:1", access: ProjectProgramAccess(view: nil), pause: {})
        await model.open()
        XCTAssertEqual(model.shown, .unreachable)
    }

    func testAnOlderServerWithoutProjectsShowsNoProjects() async {
        let store = ProjectsStore(projects: nil)
        await store.load()
        XCTAssertEqual(store.phase, .unsupported)
        XCTAssertTrue(store.projects.isEmpty)
    }

    func testASuggestionNamesTheProjectTheVersionTheFileAndTheLine() {
        let words = M.projectSuggestion(project: "家庭账本", path: "src/app.ts", line: 13, source: .version(2), words: "存到本机")
        for part in ["家庭账本", "2", "src/app.ts", "13", "存到本机"] { XCTAssertTrue(words.contains(part), "\(part) is missing from \(words)") }
    }
}
