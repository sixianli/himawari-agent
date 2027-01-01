import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXCEPTION_LISTS,
  findDeadlineProblems,
  readExceptions,
} from "../../scripts/check-exception-deadlines.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(root, "scripts/check-exception-deadlines.mjs");
const OWNER = "cmsg_01EE1hey9cboYNfwFnBv5dgrJ88EWWggrq6gApWNbDhNki";
const TODAY = "2027-01-10";

const folders = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function item(fields) {
  return { list: "scripts/list.json", name: "one", file: "packages/one.ts", fields };
}

function found(fields, options = {}) {
  return findDeadlineProblems([item(fields)], { today: TODAY, changed: [], ...options });
}

describe("every known exception either stays for good or has a day it ends", () => {
  it("accepts one that says it stays, and one with a day and a thread", () => {
    expect(found({ lasting: true })).toEqual({ errors: [], notices: [] });
    expect(found({ due: "2027-02-28", owner: OWNER })).toEqual({ errors: [], notices: [] });
  });

  it.each([
    ["neither", {}, "EXCEPTION_NO_DEADLINE"],
    ["both", { lasting: true, due: "2027-02-28", owner: OWNER }, "EXCEPTION_BOTH"],
    ["a day that does not exist", { due: "2027-02-30", owner: OWNER }, "EXCEPTION_BAD_DATE"],
    ["words in place of a day", { due: "以后", owner: OWNER }, "EXCEPTION_BAD_DATE"],
    ["no thread", { due: "2027-02-28" }, "EXCEPTION_NO_OWNER"],
    ["a name in place of a thread", { due: "2027-02-28", owner: "iPhone" }, "EXCEPTION_NO_OWNER"],
    ["91 days ahead", { due: "2027-04-11", owner: OWNER }, "EXCEPTION_TOO_FAR"],
  ])("rejects %s", (_name, fields, code) => {
    const { errors } = found(fields);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`${code} scripts/list.json one`);
  });

  it("accepts 90 days ahead and the day itself", () => {
    expect(found({ due: "2027-04-10", owner: OWNER }).errors).toEqual([]);
    expect(found({ due: TODAY, owner: OWNER })).toEqual({ errors: [], notices: [] });
  });

  it("once the day is past, stops changes that touch its file or its list, and only tells the others", () => {
    const late = { due: "2027-01-09", owner: OWNER };
    for (const changed of [["packages/one.ts"], ["scripts/list.json"]])
      expect(found(late, { changed }).errors[0]).toContain("EXCEPTION_OVERDUE");
    const elsewhere = found(late, { changed: ["packages/two.ts"] });
    expect(elsewhere.errors).toEqual([]);
    expect(elsewhere.notices[0]).toContain("EXCEPTION_OVERDUE_ELSEWHERE");
    expect(found(late, { overdueBlocksAll: true }).errors[0]).toContain("EXCEPTION_OVERDUE");
  });
});

describe("the lists of this repository", () => {
  it("reads entries from all five lists", () => {
    const lists = new Set(readExceptions(root).map(({ list }) => list));
    expect([...lists].sort()).toEqual(EXCEPTION_LISTS.map(({ path: file }) => file).sort());
  });

  it("the daily run turns red for an overdue entry no change touches", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "exception-deadlines-"));
    folders.push(folder);
    for (const { path: file } of EXCEPTION_LISTS) {
      mkdirSync(path.join(folder, path.dirname(file)), { recursive: true });
      const text =
        file === "scripts/test-clock-limits-allowed.json"
          ? { "test/a.test.ts": { count: 1, due: "2027-01-09", owner: OWNER } }
          : file === "ci/operations-pending.json"
            ? { operations: {}, notInstalled: {} }
            : file === "scripts/whole-file-reads-allowed.json"
              ? {}
              : [];
      writeFileSync(path.join(folder, file), JSON.stringify(text));
    }
    execFileSync("git", ["init", "-q", folder]);
    const run = (...args) =>
      spawnSync(process.execPath, [script, "--root", folder, "--today", TODAY, ...args], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_EVENT_PATH: "" },
      });
    const quiet = run();
    expect(quiet.stdout).toContain("EXCEPTION_OVERDUE_ELSEWHERE");
    expect(quiet.status).toBe(0);
    const daily = run("--all-overdue");
    expect(daily.stderr).toContain("EXCEPTION_OVERDUE scripts/test-clock-limits-allowed.json");
    expect(daily.status).toBe(1);
  });
});
