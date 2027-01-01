import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkMacPlaces,
  checkRepository,
  checkTable,
  ENTRY_PATH,
  entriesInCode,
  MAC_PATH,
  macPlaces,
  PAGE_PATH,
  TABLE_PATH,
} from "../../clients/apple/scripts/check-information-architecture.mjs";

const root = path.join(import.meta.dirname, "../..");
const read = (relative) => readFileSync(path.join(root, relative), "utf8");
const table = () => JSON.parse(read(TABLE_PATH));
const entrySource = read(ENTRY_PATH);
const pageSource = read(PAGE_PATH).split(/\n\s*private func destination/u)[0];

describe("the Himawari page information architecture check", () => {
  it("passes on the entries and table in the repository", () => {
    expect(checkRepository()).toEqual([]);
  });

  it("fails when the evaluation row comes back as an entry without a row in the table", () => {
    const source = entrySource
      .replace(
        "    case about\n    case developer\n",
        "    case about\n    case developer\n    case evaluation\n",
      )
      .replace(
        "case .about, .developer: .about\n",
        "case .about, .developer: .about\n        case .evaluation: .using\n",
      );
    const errors = checkTable({
      table: table(),
      code: entriesInCode(source),
      pageSource,
    });
    expect(errors).toEqual([expect.stringMatching(/^IA_ENTRY_NOT_IN_TABLE evaluation\b/u)]);
  });

  it("fails when the code moves passwords back to another group than the table names", () => {
    const source = entrySource
      .replace(
        "case .personalization, .notifications, .voice, .dataAndApps: .using",
        "case .personalization, .notifications, .voice, .dataAndApps, .passwords: .using",
      )
      .replace("case .passwords, .noMoreAsking", "case .noMoreAsking");
    const errors = checkTable({
      table: table(),
      code: entriesInCode(source),
      pageSource,
    });
    expect(errors).toEqual([
      "IA_GROUP_MISMATCH passwords: code puts it in using, the table says guarding",
    ]);
  });

  it("fails when an entry gives this project or no source as its benchmark", () => {
    const changed = table();
    changed.entries.find((entry) => entry.id === "about").benchmark = [
      "https://github.com/sixianli/himawari-agent",
    ];
    const errors = checkTable({
      table: changed,
      code: entriesInCode(entrySource),
      pageSource,
    });
    expect(errors).toContain(
      "IA_BENCHMARK_MISSING about: name a first-party source outside this project",
    );
  });

  it("fails when a table row stays after its entry is gone from the code", () => {
    const changed = table();
    changed.entries.push({ ...changed.entries[0], id: "privacy" });
    const errors = checkTable({
      table: changed,
      code: entriesInCode(entrySource),
      pageSource,
    });
    expect(errors).toEqual(["IA_ENTRY_GONE privacy: it is no longer a HerEntry case"]);
  });

  it("fails when the Himawari page gets a hand-written row outside HerEntry", () => {
    const errors = checkTable({
      table: table(),
      code: entriesInCode(entrySource),
      pageSource: `${pageSource}\nNavigationLink(value: Page.evaluation) { Text("x") }`,
    });
    expect(errors).toEqual([expect.stringMatching(/^IA_HAND_WRITTEN_ROW .*Page\.evaluation/u)]);
  });

  it("fails on the page as it was before ADR 0419, with matters listed under who Himawari is", () => {
    const own = [
      "soul",
      "memory",
      "skills",
      "files",
      "projects",
      "ahead",
      "past",
      "mailbox",
      "phone",
    ];
    const before = new Map([
      ...own.map((id) => [id, "own"]),
      ["settings", "more"],
      ["developer", "more"],
    ]);
    const changed = table();
    changed.groups = changed.groups.filter((group) => !["matters", "kept"].includes(group.id));
    for (const entry of changed.entries) entry.group = before.get(entry.id) ?? entry.group;
    const source = entrySource
      .replace(
        "    case matters\n    case portrait\n    case own\n    case kept\n",
        "    case portrait\n    case own\n",
      )
      .replace("    static let onTasksPage: [HerEntryGroup] = [.matters]\n", "")
      .replace("[.own, .kept, .more]", "[.own, .more]")
      .replace(
        /case \.ahead, \.past: \.matters[\s\S]*?case \.settings: \.more/u,
        `case .look: .portrait\n        case ${own.map((id) => `.${id}`).join(", ")}: .own\n        case .settings, .developer: .more`,
      )
      .replace("case .about, .developer: .about", "case .about: .about");
    expect(checkTable({ table: changed, code: entriesInCode(source), pageSource })).toEqual(
      ["ahead", "past"].map((id) =>
        expect.stringMatching(
          new RegExp(`^IA_QUESTION_MISMATCH ${id}: it answers now, but own answers who`, "u"),
        ),
      ),
    );
  });

  it("fails when an entry or a group does not say which question it answers", () => {
    const changed = table();
    delete changed.entries.find((entry) => entry.id === "ahead").question;
    delete changed.groups.find((group) => group.id === "kept").question;
    expect(checkTable({ table: changed, code: entriesInCode(entrySource), pageSource })).toEqual([
      expect.stringMatching(/^IA_GROUP_QUESTION_MISSING kept\b/u),
      expect.stringMatching(/^IA_ENTRY_QUESTION_MISSING ahead\b/u),
    ]);
  });

  it("fails when an entry is in two groups or a group is on two pages", () => {
    const changed = table();
    changed.entries.push({ ...changed.entries.find((entry) => entry.id === "past") });
    const source = entrySource
      .replace(
        "case .files, .projects, .mailbox, .phone: .kept",
        "case .files, .projects, .mailbox, .phone: .kept\n        case .ahead: .matters",
      )
      .replace("[.own, .kept, .more]", "[.own, .kept, .more, .matters]");
    expect(checkTable({ table: changed, code: entriesInCode(source), pageSource })).toEqual([
      "IA_ENTRY_TWICE past: one entry belongs to one group",
      "IA_ENTRY_TWICE ahead: one entry belongs to one group",
      "IA_GROUP_TWICE matters: it is on two pages",
    ]);
  });

  it("fails when the tasks page gets a hand-written row outside HerEntry", () => {
    const errors = checkTable({
      table: table(),
      code: entriesInCode(entrySource),
      pageSource,
      tasksPageSource: 'NavigationLink(value: HerPage.Page.mailbox) { Text("x") }',
    });
    expect(errors).toEqual([expect.stringMatching(/^IA_HAND_WRITTEN_ROW .*Page\.mailbox/u)]);
  });

  it("fails on the four rows that were only doors before ADR 0434", () => {
    const rows = ["timers", "tasks", "doneActions", "owed"]
      .map((id) => `NavigationLink(value: HerPage.Page.${id}) { }`)
      .join("\n");
    const errors = checkTable({
      table: table(),
      code: entriesInCode(entrySource),
      pageSource,
      tasksPageSource: rows,
    });
    expect(errors).toHaveLength(4);
    for (const error of errors) expect(error).toMatch(/^IA_HAND_WRITTEN_ROW /u);
  });

  it("lets the tasks page link only to entries that HerEntry puts on it", () => {
    const row = "NavigationLink(value: HerPage.Page.past(.matters)) { }";
    const check = (source) =>
      checkTable({
        table: table(),
        code: entriesInCode(source),
        pageSource,
        tasksPageSource: row,
      }).filter((error) => error.startsWith("IA_HAND_WRITTEN_ROW"));
    expect(check(entrySource)).toEqual([]);
    const moved = entrySource
      .replace("case .ahead, .past: .matters", "case .ahead: .matters")
      .replace("case .files, ", "case .past, .files, ");
    expect(check(moved)).toEqual([expect.stringMatching(/Page\.past/u)]);
  });
});

describe("where each entry is on the Mac", () => {
  const macSource = read(MAC_PATH);

  it("fails on the first Mac sidebar, which had no files, tasks or done actions and said nothing about it", () => {
    const first = macSource
      .replace("        case .files: .files\n", "")
      .replace("        case .tasks: .past\n", "")
      .replace("        case .doneActions: .past\n", "");
    expect(checkMacPlaces({ table: table(), mac: macPlaces(first) })).toEqual(
      ["past", "files"].map((id) =>
        expect.stringMatching(new RegExp(`^IA_MAC_SIDEBAR_MISMATCH ${id}\\b`, "u")),
      ),
    );
  });

  it("fails when one of the two sidebar rows of an entry disappears", () => {
    const lost = macSource.replace("        case .owed: .ahead\n", "");
    expect(checkMacPlaces({ table: table(), mac: macPlaces(lost) })).toEqual([
      expect.stringMatching(
        /^IA_MAC_SIDEBAR_MISMATCH ahead: .* as timers, the table says timers, owed/u,
      ),
    ]);
  });

  it("fails when a new entry says nothing about the Mac or is left out without a reason", () => {
    const changed = table();
    delete changed.entries.find((entry) => entry.id === "devices").mac;
    changed.entries.find((entry) => entry.id === "voice").mac = { place: "none" };
    const errors = checkMacPlaces({ table: changed, mac: macPlaces(macSource) });
    expect(errors).toEqual([
      expect.stringMatching(/^IA_MAC_LEFT_OUT voice\b/u),
      expect.stringMatching(/^IA_MAC_PLACE_MISSING devices\b/u),
    ]);
  });

  it("fails when a settings page is renamed away from what the table names", () => {
    const errors = checkMacPlaces({
      table: table(),
      mac: macPlaces(macSource.replace("    case about\n", "    case version\n")),
    });
    expect(errors).toEqual([
      expect.stringMatching(/^IA_MAC_TAB_GONE about\b/u),
      expect.stringMatching(/^IA_MAC_TAB_EMPTY version\b/u),
    ]);
  });
});
