import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  appleSources,
  declaredInHistory,
  findSwiftNameProblems,
} from "../../clients/apple/scripts/check-swift-names.mjs";

const script = fileURLToPath(
  new URL("../../clients/apple/scripts/check-swift-names.mjs", import.meta.url),
);
const found = (sources, history) =>
  findSwiftNameProblems(
    Object.entries(sources).map(([file, source]) => ({ file, source })),
    history,
  ).map(({ file, line, kind, text }) => `${kind} ${file}:${line} ${text}`);

const settingsPage = (parameter) => `
struct SettingsPage<Content: View>: View {
    var title: String? = nil
    var close: (() -> Void)? = nil
${parameter}    @ViewBuilder let content: Content
    @Environment(\\.herInSidebar) private var inSidebar

    var body: some View { List { content } }
}
`;
const mailboxPage = `
struct MailboxPage: View {
    var body: some View {
        SettingsPage(title: M.mailboxTitle, iconRows: false) {
            Text("x")
        }
    }
}
`;

it("fails the 2026-12-23 merge where one branch removed a parameter the other still passed", () => {
  const together = {
    "Sources/HimawariManage/Settings/SettingsParts.swift": settingsPage(""),
    "Sources/HimawariManage/Mailbox/MailboxPage.swift": mailboxPage,
  };
  expect(found(together)).toEqual([
    "call Sources/HimawariManage/Mailbox/MailboxPage.swift:4 SettingsPage(title:iconRows:)",
  ]);
  expect(
    found({
      ...together,
      "Sources/HimawariManage/Settings/SettingsParts.swift": settingsPage(
        "    var iconRows = true\n",
      ),
    }),
  ).toEqual([]);
});

it("[I-112] fails the 2026-12-25 merge whose extension still handed self.init a parameter the type had dropped", () => {
  const opening = (parameter) => ({
    "Sources/HimawariCore/BrowserLive.swift": `
public struct BrowserLiveOpening: Identifiable, Equatable, Sendable {
    public let threadId: String
    public let takeOver: Bool
    public let spot: String?

    public init(threadId: String,${parameter} takeOver: Bool, spot: String? = nil) {
        self.threadId = threadId
        self.takeOver = takeOver
        self.spot = spot
    }
}
`,
    "Sources/HimawariManage/DeviceActions/DeviceActionViews.swift": `
extension BrowserLiveOpening {
    init?(takingOver approval: PendingApproval) {
        self.init(threadId: approval.threadId,${parameter && " browser: .owner,"} takeOver: true, spot: approval.spot)
    }

    init?(lookingAtPaymentOf approval: PendingApproval) {
        self.init(threadId: approval.threadId, browser: .owner, takeOver: false)
    }
}
`,
  });
  expect(found(opening(""))).toEqual([
    "call Sources/HimawariManage/DeviceActions/DeviceActionViews.swift:8 BrowserLiveOpening.self.init(threadId:browser:takeOver:)",
  ]);
  expect(found(opening(" browser: BrowserPlace,"))).toEqual([]);
});

const respondsTo = (call, parameter = "answer: ApprovalAnswer") => ({
  "Sources/HimawariCore/DeviceActionAPI.swift": `
public struct DeviceActionAPI: Sendable {
    public func respond(to approval: PendingApproval, ${parameter}, days: Int? = nil, confirm: DeviceKeySigner?, reason: String?) async throws {}
}
`,
  "Sources/HimawariCore/Handover.swift": `
enum HandoverPart { case reply(to: String, reason: String) }
extension Handover { func reply(to: String, reason: String, days: Int) {} }
`,
  "Tests/HimawariCoreTests/ApprovalAllowanceTests.swift": `
@Test func paying() async throws {
    _ = try await api(exchange).${call}
    parts.append(.reply(to: "a", reason: "r"))
}
`,
});

it("[I-112] fails the 2026-12-26 merge whose new tests called a method by the parameter the other pull request renamed", () => {
  const old = 'respond(to: payment(), approved: true, confirm: signer, reason: "r")';
  const now = 'respond(to: payment(), answer: .approved, confirm: signer, reason: "r")';
  expect(found(respondsTo(old))).toEqual([
    "call Tests/HimawariCoreTests/ApprovalAllowanceTests.swift:3 .respond(to:approved:confirm:reason:)",
  ]);
  expect(found(respondsTo(now))).toEqual([]);
  expect(found(respondsTo(old, "approved: Bool"))).toEqual([]);
});

const herScreens = (parameters, call) => ({
  "Sources/HimawariManage/ManageDemo.swift": `
struct ManageDemo: View {
    let senses: HerSenses?
    var body: some View { ${call} }
    private func her(_ path: [Page], ${parameters}) -> some View { Color.clear }
}
`,
});

it("[I-112] fails the 2026-12-26 merge that kept its own parameter list for a function the other pull request had added one to", () => {
  const ours = "allowances: Bool = true, actions: Model = .demo()";
  const both = "allowances: Bool = true, actions: Model = .demo(), senses: HerSenses? = nil";
  const call = "her([.dataAndApps], actions: .demo(calendarAllowed: true), senses: senses)";
  expect(found(herScreens(ours, call))).toEqual([
    "call Sources/HimawariManage/ManageDemo.swift:4 her(_:actions:senses:)",
  ]);
  expect(found(herScreens(both, call))).toEqual([]);
  expect(found(herScreens(ours, "Text(title(her, actions: 1, senses: 2))"))).toEqual([]);
  expect(
    found(herScreens("of material: Clay? = nil, _ more: Clay...", "her([], a, b, of: c)")),
  ).toEqual([]);
});

const transcript = (inset) => `
struct TranscriptState { var bottomInset: CGFloat = 0 }
struct TranscriptStage: View {
    let state: TranscriptState
    var body: some View { Color.clear.padding(.bottom, ${inset}) }
}
`;

it("fails the 2026-12-22 merge that moved a property into another type but left its readers behind", () => {
  const file = "Sources/HimawariChat/ChatTranscript.swift";
  expect(found({ [file]: transcript("bottomInset") })).toEqual([`scope ${file}:5 bottomInset`]);
  expect(found({ [file]: transcript("state.bottomInset") })).toEqual([]);
});

it("knows the name a list of bindings gives each row", () => {
  const file = "Sources/HimawariManage/Phone/PhoneCardViews.swift";
  const rows = (given) => `
struct Lane { var eight = 0 }
struct PhoneCardRows: View {
    @Binding var telling: [Telling]
    var body: some View { ForEach($telling) { ${given} in Toggle(isOn: $eight.on) { Text(eight.what) } } }
}
`;
  expect(found({ [file]: rows("$eight") })).toEqual([]);
  expect(found({ [file]: rows("$row") })).toEqual([`scope ${file}:5 eight`]);
});

const settingsRoot = (rootSheet, containerSheet) => `
struct SettingsRootView: View {
    @State private var sensesOpen = false
    var body: some View { List {}${rootSheet} }
}
struct SettingsPage<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View { List { content }${containerSheet} }
}
`;

it("fails the 2026-11-15 merge that put a sheet into the struct that does not own its state", () => {
  const file = "Sources/HimawariManage/SettingsRootView.swift";
  const sheet = ".sheet(isPresented: $sensesOpen) { senses }";
  expect(found({ [file]: settingsRoot("", sheet) })).toEqual([`scope ${file}:8 sensesOpen`]);
  expect(found({ [file]: settingsRoot(sheet, "") })).toEqual([]);
});

it("fails an iPhone-only unit test that still passes parameters its model dropped", () => {
  expect(
    found({
      "Sources/HimawariChat/ChatView.swift":
        "struct ChatRowModel: Equatable {\n    let row: ChatRow\n    var selecting = false\n}\n",
      "Tests/HimawariChatTests/HeightsTests.swift":
        "#if os(iOS)\nfunc model(_ row: ChatRow) -> ChatRowModel {\n    ChatRowModel(row: row, why: .none, recalled: [])\n}\n#endif\n",
    }),
  ).toEqual(["call Tests/HimawariChatTests/HeightsTests.swift:3 ChatRowModel(row:why:recalled:)"]);
});

it("fails a call that leaves out a parameter without a default, and a name its type no longer has", () => {
  expect(
    found({
      "Sources/HimawariManage/Strings.swift": 'enum M {\n    static let title = "x"\n}\n',
      "Sources/HimawariManage/A.swift":
        "struct Card: View {\n    let title: String\n    let detail: String\n    var body: some View { Text(title) }\n}\nlet card = Card(title: M.exportTitle)\n",
    }),
  ).toEqual([
    "call Sources/HimawariManage/A.swift:6 Card(title:)",
    "member Sources/HimawariManage/A.swift:6 M.exportTitle",
  ]);
});

it("fails the 2026-12-23 commit whose new class hid a type of the same name in another module", () => {
  const sources = (name) => ({
    "Sources/HimawariCore/Execution.swift":
      "public enum TranscriptLayout {\n    public static func resendableQuestion(of runId: String) -> String? { nil }\n}\n",
    [`Sources/HimawariChat/${name}.swift`]: `import UIKit\nfinal class ${name}: UICollectionViewLayout {\n    var rising = false\n}\n`,
    "Sources/HimawariChat/ChatStore.swift":
      "let owner = TranscriptLayout.resendableQuestion(of: runId)\nlet runId = String()\n",
  });
  expect(found(sources("TranscriptLayout"))).toEqual([
    "member Sources/HimawariChat/ChatStore.swift:1 TranscriptLayout.resendableQuestion",
  ]);
  expect(found(sources("TranscriptStackLayout"))).toEqual([]);
});

const chartFile = (declaration) =>
  `struct Scatter: View {\n    var body: some View { Chart {}.modifier(DeveloperChartPick { _ in }) }\n}\n${declaration}`;
const chartPick =
  "struct DeveloperChartPick: ViewModifier {\n    let act: (CGPoint) -> Void\n    func body(content: Content) -> some View { content }\n}\n";

it("fails the 2026-12-23 merge where one branch deleted a type size the other had just started using", () => {
  const tokens = (sizes) =>
    `public enum DesignTokens {\n    public enum TypeScale {\n${sizes}        public static let title1 = 34\n    }\n}\n`;
  const merged = (sizes, size) => ({
    "Sources/HimawariDesign/Generated/DesignTokens.swift": tokens(sizes),
    "Sources/HimawariChat/BrowserSightDemo.swift": `let view = Text(words)\n    .hmType(DesignTokens.TypeScale.${size})\n`,
  });
  expect(found(merged("", "pairingNumber"))).toEqual([
    "member Sources/HimawariChat/BrowserSightDemo.swift:2 DesignTokens.TypeScale.pairingNumber",
  ]);
  expect(found(merged("        public static let pairingNumber = 54\n", "pairingNumber"))).toEqual(
    [],
  );
  expect(found(merged("", "title1"))).toEqual([]);
});

it("fails the 2026-12-23 commit that moved a chart to a new file and left the type it needs deleted", () => {
  const root = mkdtempSync(path.join(tmpdir(), "swift-names-"));
  const git = (...args) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  const write = (file, source) => writeFileSync(path.join(root, file), source);
  const check = () => {
    const { status, stdout, stderr } = spawnSync("node", [script, root], { encoding: "utf8" });
    return { status, stdout, reported: stderr.match(/^SWIFT_NAMES_GONE \S+ \S+/gmu) };
  };
  try {
    for (const directory of ["Sources", "App", "Tests"]) mkdirSync(path.join(root, directory));
    git("init", "--quiet");
    write("Sources/DeveloperPage.swift", chartFile(chartPick));
    git("add", ".");
    git("commit", "--quiet", "--message", "one");
    expect(check()).toMatchObject({ status: 0, reported: null });

    rmSync(path.join(root, "Sources/DeveloperPage.swift"));
    write("Sources/DeveloperSummaries.swift", chartFile(""));
    git("add", ".");
    git("commit", "--quiet", "--message", "two");
    expect(check()).toMatchObject({
      status: 1,
      reported: ["SWIFT_NAMES_GONE Sources/DeveloperSummaries.swift:2 DeveloperChartPick"],
    });

    write("Sources/DeveloperSummaries.swift", chartFile(chartPick));
    expect(check()).toMatchObject({ status: 0, reported: null });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("leaves a type alone when it is Apple's, declared somewhere else now, or only a generic name", () => {
  const source =
    "struct Card<Header: View>: Layout {\n    let header: Header\n    let kind: Kind\n    let gap: Spacing\n    var body: some View { Text(verbatim: name) }\n}\n";
  const elsewhere = "enum Mode {\n    enum Kind { case a }\n    typealias Spacing = CGFloat\n}\n";
  expect(
    found(
      { "Sources/HimawariManage/A.swift": source, "Sources/HimawariManage/B.swift": elsewhere },
      { onceDeclared: ["Layout", "Kind", "Spacing", "Header"] },
    ),
  ).toEqual([]);
});

it("accepts the ways the App really writes calls, bindings and platform-only code", () => {
  expect(
    found({
      "Sources/HimawariManage/Strings.swift": "enum L {\n    static let title = 1\n}\n",
      "Sources/HimawariManage/A.swift": `
struct Doors {
    let open: (String) -> Void
    #if os(iOS)
    let lift: Int
    #endif
    @PuckSide private var side: CGFloat
}
struct Row<Icon: View>: View {
    typealias L = Layout.Row
    let title: String
    var detail: String?
    @ViewBuilder let icon: Icon
    var body: some View { Text(title).padding(L.gap) }
}
enum Layout { enum Row { static let gap = 1 } }
enum Phase { case running(read: Int, total: Int), idle }
extension [Phase] {
    var newest: Phase? { last }
}
func use(_ phases: [Phase], detail: String?) {
    #if os(iOS)
    let doors = Doors(open: { title in print(title) }, lift: 1)
    #else
    let doors = Doors(open: { title in print(title) })
    #endif
    let row = Row(title: "\\(phases.count) // SettingsPage(nothing: 1)") { Text("x") }
    if let detail, let total = phases.first { print(detail, total) }
    for case .running(let read, let total) in phases { print(read, total) }
    let mix = { (target: (Double, Double), share: Double) in target.0 * share }
    let told: @convention(block) (Int) -> Void = { _ in }
    let link = text.matches(of: /https:\\/\\/x(?="|$)/)
}
`,
      "Sources/HimawariManage/B.swift":
        "struct Holder { let last: Int; let target: Int; let title: Int; let total: Int; let read: Int; let block: Int }\n",
    }),
  ).toEqual([]);
});

it("notices when a declaration in the Apple sources changes under its callers", () => {
  const sources = appleSources().filter(({ source }) => source.includes("SettingsPage"));
  expect(findSwiftNameProblems(sources)).toEqual([]);
  const changed = sources.map(({ file, source }) => ({
    file,
    source: file.endsWith("/SettingsParts.swift")
      ? source.replace("    var systemBar = true\n", "")
      : source,
  }));
  expect(findSwiftNameProblems(changed).map(({ text }) => text)).toContain(
    "SettingsPage(systemBar:)",
  );
});

it("[I-112] finds a pattern that takes apart more or fewer values than the case now carries", () => {
  const declared =
    "enum DeviceAPIError: Error {\n    case unreachable, server(status: Int, code: String?, reason: String? = nil)\n}\n";
  const caught = (pattern) =>
    found({
      "Sources/HimawariCore/DeviceAPIClient.swift": declared,
      "Sources/HimawariManage/DataExportStore.swift": `
struct Store {
    func save() {
        do { try load() } catch ${pattern} where status == 404 { reload() } catch {}
    }
    func load() throws {}
    func reload() {}
}
`,
    });
  expect(caught("DeviceAPIError.server(let status, _, _, _)")).toHaveLength(1);
  expect(caught("let DeviceAPIError.server(status, _)")).toHaveLength(1);
  expect(caught("DeviceAPIError.server(let status, _, _)")).toEqual([]);
  expect(caught("DeviceAPIError.server(let status)")).toEqual([]);
  expect(
    found({
      "Sources/HimawariCore/DeviceAPIClient.swift": declared,
      "Sources/HimawariManage/Read.swift":
        "func code(_ error: DeviceAPIError) -> Int {\n    if case let .server(status, code, reason, extra) = error { return status }\n    return 0\n}\n",
    }),
  ).toHaveLength(1);
});

const demoScenes = (declared, taken) =>
  `enum DemoScene: String {\n    case chat, her, herSkills\n${declared}}\nfunc hidden(_ scene: DemoScene) -> Bool {\n    switch scene {\n    case .chat: false\n    case .her, .herSkills${taken}: true\n    }\n}\n`;

it("[I-112] fails the 2026-12-24 merge that brought back a scene another branch had deleted", () => {
  const root = mkdtempSync(path.join(tmpdir(), "swift-names-"));
  const git = (...args) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  const write = (source) => writeFileSync(path.join(root, "Sources/DemoScenes.swift"), source);
  const check = () => {
    const { status, stderr } = spawnSync("node", [script, root], { encoding: "utf8" });
    return { status, reported: stderr.match(/^SWIFT_NAMES_CASE \S+ \S+/gmu) };
  };
  const evals = '    case herDeveloperEvals = "next-14-her-developer-evals"\n';
  try {
    for (const directory of ["Sources", "App", "Tests"]) mkdirSync(path.join(root, directory));
    git("init", "--quiet");
    write(demoScenes(evals, ", .herDeveloperEvals"));
    git("add", ".");
    git("commit", "--quiet", "--message", "one");
    expect(check()).toEqual({ status: 0, reported: null });

    write(demoScenes("", ", .herDeveloperEvals"));
    expect(check()).toEqual({
      status: 1,
      reported: ["SWIFT_NAMES_CASE Sources/DemoScenes.swift:7 .herDeveloperEvals"],
    });

    write(demoScenes("", ""));
    expect(check()).toEqual({ status: 0, reported: null });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("leaves Apple's own cases alone when one shares its name with a case we once had", () => {
  expect(
    found(
      {
        "Sources/HimawariChat/Drag.swift":
          "enum Upload { case changed, sent }\nfunc moved(_ touch: UIGestureRecognizer) {\n    switch touch.state {\n    case .began, .changed: grow()\n    case .ended: settle()\n    default: break\n    }\n}\nlet face = Font.system(size: 12, weight: .medium)\n",
      },
      { onceCases: ["began", "medium"] },
    ).filter((problem) => problem.startsWith("case ")),
  ).toEqual([]);
});

it("[I-112] finds a closure written for an environment entry that now hands over another number of values", () => {
  const declared = `
extension EnvironmentValues {
    @Entry public var chatApprovalCard: (@MainActor (_ runId: String, _ openList: @escaping () -> Void, _ leavePage: @escaping () -> Void) -> AnyView)? = nil
    @Entry public var chatStopRun: (@MainActor @Sendable (_ threadId: String) async throws -> Void)? = nil
}
`;
  const caught = (use) =>
    found({
      "Sources/HimawariChat/ChatVoice.swift": declared,
      "Sources/HimawariShell/DemoScenes.swift": `
struct DemoChatFromLine: View {
    var actions = 1
    var body: some View {
        Text("x")
            ${use}
    }
}
`,
    });
  expect(
    caught(
      ".environment(\\.chatApprovalCard, { [actions] runId, openList in AnyView(Text(runId)) })",
    ),
  ).toEqual([
    "closure Sources/HimawariShell/DemoScenes.swift:6 chatApprovalCard takes=3 written=2",
  ]);
  expect(
    caught(".environment(\\.chatApprovalCard) { runId, openList in AnyView(Text(runId)) }"),
  ).toHaveLength(1);
  expect(
    caught(
      ".environment(\\.chatApprovalCard, { [actions] runId, openList, _ in AnyView(Text(runId)) })",
    ),
  ).toEqual([]);
  expect(caught(".environment(\\.chatStopRun, { _ in })")).toEqual([]);
  expect(caught(".environment(\\.chatStopRun) { (threadId: String) in }")).toEqual([]);
  expect(caught(".environment(\\.chatStopRun, { print($0) })")).toEqual([]);

  const kept = (type) =>
    caught(`.environment(\\.chatApprovalCard, approvalCard)
    }

    private var approvalCard: ${type} {
        return nil`);
  expect(kept("(@MainActor (String, @escaping () -> Void) -> AnyView)?")).toEqual([
    "closure Sources/HimawariShell/DemoScenes.swift:6 chatApprovalCard takes=3 written=2",
  ]);
  expect(
    kept("(@MainActor (String, @escaping () -> Void, @escaping () -> Void) -> AnyView)?"),
  ).toEqual([]);
});

it("[I-112] finds a list still written as tuples after its parameter became a list of our own type", () => {
  const caught = (runs, declared = "[DemoRun]") =>
    found({
      "Sources/HimawariChat/DemoChat.swift": `
struct DemoRun {
    let runId: String
    static func done(_ runId: String, for question: String?) -> DemoRun { DemoRun(runId: runId) }
}
private func osaka(messages: [[String: Any]], runs: ${declared}, texts: [String: String]) -> Int { 1 }
func skillSaved() -> Int {
    osaka(
        messages: [["id": "m1"]],
        runs: ${runs},
        texts: ["text:m1": "存成技能"]
    )
}
`,
    }).filter((problem) => problem.startsWith("element "));
  expect(caught('[("run:0a", "completed")]')).toEqual([
    "element Sources/HimawariChat/DemoChat.swift:8 osaka(runs:) takes=[DemoRun] written=[(…)]",
  ]);
  expect(caught('[.done("run:0a", for: "m1"), ("run:0b", "queued")]')).toHaveLength(1);
  expect(caught('[.done("run:0a", for: "m1")]')).toEqual([]);
  expect(caught("[]")).toEqual([]);
  expect(caught('[(DemoRun(runId: "run:0a"))]')).toEqual([]);
  expect(caught('[("run:0a", "completed")]', "[(String, String)]")).toEqual([]);
});

it("fails the 2026-12-25 commit whose Mac test put one #require inside another", () => {
  const caught = (body) =>
    found({
      "Tests/HimawariMacUITests/MacChatApprovalTests.swift": `
func redInk() throws -> Int {
${body}
    return 0
}
`,
    }).filter((problem) => problem.startsWith("macro "));
  expect(
    caught(`    let canvas = try #require(CGContext(
        data: nil,
        space: try #require(CGColorSpace(name: CGColorSpace.sRGB))
    ))`),
  ).toEqual([
    "macro Tests/HimawariMacUITests/MacChatApprovalTests.swift:5 #require(… #require(…))",
  ]);
  expect(
    caught(`    let colours = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let canvas = try #require(CGContext(data: nil, space: colours))`),
  ).toEqual([]);
  expect(caught("    #expect(try #require(state.items.first).key == 1)")).toEqual([]);
});

it("fails a call to a function that another branch renamed away, as 2026-12-25 on the Himawari page", () => {
  const page = (called) => ({
    "Sources/HimawariChat/ChatStore.swift":
      "final class ChatStore {\n    func newestLine(in threadId: String) -> Int? { nil }\n}\n",
    "Sources/HimawariChat/ChatPuck.swift": `extension ChatStore {\n    func herPageMood(in threadId: String) -> Int? {\n        ${called}(in: threadId)\n    }\n}\n`,
  });
  const history = { onceNamed: ["latestProcessLine", "newestLine"] };
  expect(found(page("latestProcessLine"), history)).toEqual([
    "scope Sources/HimawariChat/ChatPuck.swift:3 latestProcessLine",
  ]);
  expect(found(page("newestLine"), history)).toEqual([]);
  const shadowed = page("latestProcessLine")["Sources/HimawariChat/ChatPuck.swift"].replace(
    "Int? {\n",
    "Int? {\n        let latestProcessLine = newestLine\n",
  );
  expect(
    found({ ...page("newestLine"), "Sources/HimawariChat/ChatPuck.swift": shadowed }, history),
  ).toEqual([]);
});

it("remembers functions and properties that were declared once, with whatever stands before them", () => {
  const root = mkdtempSync(path.join(tmpdir(), "swift-names-once-named-"));
  try {
    const git = (...args) =>
      execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    mkdirSync(path.join(root, "Sources"));
    const file = path.join(root, "Sources/A.swift");
    git("init", "-q");
    writeFileSync(
      file,
      "struct A {\n    @State private var opened = false\n    public func latestLine() {}\n    let kept = 1\n}\n",
    );
    git("add", ".");
    git("commit", "-qm", "one");
    writeFileSync(file, "struct A {\n}\n");
    git("commit", "-qam", "two");
    expect([...declaredInHistory(root).onceNamed].sort()).toEqual(["latestLine", "opened"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("[I-112] finds a type written only for iPhone but used where the Mac app compiles too", () => {
  const style = "struct RowStyle { let row: Int }";
  const caught = (declared, file, used) =>
    found({
      "Sources/HimawariChat/MessageLift.swift": declared,
      [file]: used,
    }).filter((problem) => problem.startsWith("not_on_"));
  const offers = "Sources/HimawariChat/SkillNaming.swift";
  const use = "func offers() -> Int { RowStyle(row: 1).row }";
  expect(caught(`#if os(iOS)\n${style}\n#endif`, offers, use)).toEqual([
    "not_on_macOS Sources/HimawariChat/SkillNaming.swift:1 RowStyle",
  ]);
  expect(caught(`#if os(macOS)\n${style}\n#endif`, offers, use)).toEqual([
    "not_on_iOS Sources/HimawariChat/SkillNaming.swift:1 RowStyle",
  ]);
  expect(caught(style, offers, use)).toEqual([]);
  expect(caught(`#if os(iOS)\n${style}\n#else\n${style}\n#endif`, offers, use)).toEqual([]);
  expect(caught(`#if os(iOS)\n${style}\n#endif`, offers, `#if os(iOS)\n${use}\n#endif`)).toEqual(
    [],
  );
  expect(caught(`#if os(iOS)\n${style}\n#endif`, "App/iOS/HimawariApp.swift", use)).toEqual([]);
  expect(caught(`#if os(macOS)\n${style}\n#endif`, "App/macOS/HimawariMacApp.swift", use)).toEqual(
    [],
  );
  expect(
    caught(`#if os(macOS)\n${style}\n#endif`, "Tests/HimawariCoreTests/MacTests.swift", use),
  ).toEqual([]);
});

it("[I-112] finds a colour of ours, hung on the Apple type, that nobody declares", () => {
  const caught = (used) =>
    found({
      "Sources/HimawariDesign/Palette.swift":
        "extension Color {\n    static var hmMuted: Color { .gray }\n}\nextension View {\n    func hmType() -> some View { self }\n}",
      "Sources/HimawariChat/Receipt.swift": `struct ReceiptLine {\n    var body: some View { ${used} }\n}`,
    });
  expect(caught("words.foregroundStyle(joined ? Color.hmSuccess : Color.hmMuted)")).toEqual([
    "member Sources/HimawariChat/Receipt.swift:2 Color.hmSuccess",
  ]);
  expect(caught("words.hmType().foregroundStyle(Color.hmMuted)")).toEqual([]);
});

it("[I-112] finds the 2026-12-28 example page that a release build could not compile", () => {
  const demo = `#if DEBUG
public struct DemoChatState {}
public enum DemoChatFixtures { static let now = 1 }
extension ChatStore {
    static func demo(_ state: DemoChatState) -> ChatStore { ChatStore() }
    func pretend() {}
}
#endif`;
  const page = `public struct DemoStepResults: View {
    private static func store() -> ChatStore {
        let at = DemoChatFixtures.now
        return ChatStore.demo(DemoChatState())
    }
}`;
  const caught = (file, used) =>
    found({
      "Sources/HimawariChat/ChatStore.swift":
        "public final class ChatStore {\n    static let shared = ChatStore()\n}",
      "Sources/HimawariChat/DemoChat.swift": demo,
      [file]: used,
    });
  const steps = "Sources/HimawariChat/DemoSteps.swift";
  expect(caught(steps, page).sort()).toEqual([
    `debug_only ${steps}:3 DemoChatFixtures`,
    `debug_only ${steps}:4 ChatStore.demo`,
    `debug_only ${steps}:4 DemoChatState`,
  ]);
  expect(caught(steps, `#if DEBUG\n${page}\n#endif`)).toEqual([]);
  expect(caught(steps, "func shared() -> ChatStore { ChatStore.shared }")).toEqual([]);
  const tested = `@testable import HimawariChat\n${page}`;
  expect(caught("Tests/HimawariChatTests/StepTests.swift", tested)).toEqual([]);
  expect(caught("App/UITests/StepTests.swift", tested)).toEqual([]);
});

it("[I-112] keeps apart an example's nested type and the Apple type of the same name", () => {
  expect(
    found({
      "Sources/HimawariMacUI/Demo.swift":
        "#if DEBUG\nstruct Demo {\n    enum Scene { case one }\n}\n#endif",
      "Sources/HimawariMacUI/Main.swift":
        "struct Main {\n    var body: some Scene { WindowGroup {} }\n}",
    }),
  ).toEqual([]);
});

it("[I-112] finds the 2026-12-31 error another module made without a public init (TestFlight 545)", () => {
  const caught = (init, used = "", kind = "struct") =>
    found({
      "Sources/HimawariCore/PhoneErrand.swift": `public ${kind} PhoneErrandOver: Error {
    public let end: PhoneErrandEnd
${init}}
public enum PhoneErrandEnd { case phoneCall }
func here() -> PhoneErrandOver { PhoneErrandOver(end: .phoneCall) }`,
      "Sources/HimawariShell/PhoneErrandHost.swift": `#if os(iOS) && canImport(ScreenCaptureKit)
${used}func run() throws {
    throw PhoneErrandOver(end: .phoneCall)
}
#endif`,
    });
  const line = "Sources/HimawariShell/PhoneErrandHost.swift";
  const written = "init(end: PhoneErrandEnd) { self.end = end }\n";
  expect(caught("")).toEqual([`hidden ${line}:3 PhoneErrandOver(end:)`]);
  expect(caught(`    ${written}`)).toEqual([`hidden ${line}:3 PhoneErrandOver(end:)`]);
  expect(caught(`    ${written}`, "", "final class")).toEqual([
    `hidden ${line}:3 PhoneErrandOver(end:)`,
  ]);
  expect(caught(`    public ${written}`)).toEqual([]);
  expect(caught("", "@testable import HimawariCore\n")).toEqual([]);
});

it("[I-112] finds the 2026-12-30 example page another module could not see", () => {
  const caught = (access, used = "") =>
    found({
      "Sources/HimawariManage/ProjectsDemo.swift": `public enum ProjectsDemo {
    public static let led = "kakeibo"
    ${access}static func planPage(_ projectId: String) -> some View { Text(projectId) }
}
struct Inside { static let here = planned() }
func planned() -> String { ProjectsDemo.led }`,
      "Sources/HimawariManage/ManageDemo.swift":
        "struct Shown {\n    var body: some View { ProjectsDemo.planPage(ProjectsDemo.led) }\n}",
      "Sources/HimawariMacUI/MacWindowDemo.swift": `${used}struct Shots {
    var body: some View { ProjectsDemo.planPage(ProjectsDemo.led) }
}`,
    });
  expect(caught("")).toEqual([
    "hidden Sources/HimawariMacUI/MacWindowDemo.swift:2 ProjectsDemo.planPage",
  ]);
  expect(caught("public ")).toEqual([]);
  expect(caught("", "@testable import HimawariManage\n")).toEqual([]);
});
