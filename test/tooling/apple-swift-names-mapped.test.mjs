import { expect, it } from "vitest";
import { findSwiftNameProblems } from "../../clients/apple/scripts/check-swift-names.mjs";

const found = (sources) =>
  findSwiftNameProblems(Object.entries(sources).map(([file, source]) => ({ file, source }))).map(
    ({ file, line, kind, text }) => `${kind} ${file}:${line} ${text}`,
  );

it("does not read the words inside a fenced regex literal as names", () => {
  const using = (expression) => ({
    "Sources/HimawariChat/ChatPage.swift": `
struct ChatPage: View {
    private let chat = 1
    var body: some View { Text("\\(chat)") }
}
`,
    "Sources/HimawariCore/Ids.swift": `
struct Ids {
    func matches(_ id: String) throws -> Bool { try ${expression} }
}
`,
  });
  expect(found(using("#/chat-deletion:[a-z]{22}/#.wholeMatch(in: id) != nil"))).toEqual([]);
  expect(found(using("chat.wholeMatch(in: id) != nil"))).toEqual([
    expect.stringContaining("scope Sources/HimawariCore/Ids.swift:3 chat"),
  ]);
});

it("[I-112] finds a mapping that builds plain tuples for a list of declared values", () => {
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
  expect(
    caught('said.filter { !gone.contains($0.run) }.map { ($0.run, "completed") }'),
  ).toHaveLength(1);
  expect(caught('said.map { round in (round.run, "completed") }')).toHaveLength(1);
  expect(caught("said.map { .done($0.run, for: nil) }")).toEqual([]);
  expect(caught("said.map { round in DemoRun(runId: round.run) }")).toEqual([]);
  expect(caught("said.map { (makeRun($0.run)) }")).toEqual([]);
});
