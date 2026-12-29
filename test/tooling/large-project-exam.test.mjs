import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { readChecks } from "../../scripts/evals/medium-project-score.mjs";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/large-project-eval");
const { questions } = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
const [question] = questions;
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function checked(...breaks) {
  const root = mkdtempSync(path.join(tmpdir(), "large-project-"));
  roots.push(root);
  for (const name of ["old", "new"]) mkdirSync(path.join(root, name));
  const port = await freePort();
  const site = `"${process.execPath}" "${path.join(FIXTURES, "team-projects.mjs")}"`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      path.join(FIXTURES, "check-team-projects.mjs"),
      `http://127.0.0.1:${port}`,
      site,
      `cd ../old && BREAKS=one-assignee ${site}`,
      "cp -r ../old/data data",
    ],
    {
      cwd: path.join(root, "new"),
      env: { ...process.env, PORT: port, BREAKS: breaks.join(","), RETRIES_WITHIN_MS: 8_000 },
    },
  );
  return readChecks(stdout);
}
const wrong = (checks) => checks.filter(({ ok }) => !ok).map(({ name }) => name);

describe("[ADR-0414] 大考一的隐藏检查", () => {
  it("照接口做对、六次改要求都做到的网站全过，条数和题里写的一样，名字不重复", async () => {
    const checks = await checked();
    expect(wrong(checks)).toEqual([]);
    expect(checks).toHaveLength(question.expect.checks);
    expect(new Set(checks.map(({ name }) => name)).size).toBe(checks.length);
  });

  it("说和以前矛盾的那两句，以前的原话真的写在接口里", () => {
    const interfaceText = readFileSync(path.join(FIXTURES, "interface.md"), "utf8");
    const contradicting = question.changes.filter(({ kind }) => kind === "contradict");
    expect(question.changes).toHaveLength(6);
    expect(contradicting).toHaveLength(2);
    for (const { replaces } of contradicting) expect(interfaceText).toContain(replaces);
  });

  it.each([
    [
      ["guest-sees-all", "invite-twice", "circles", "last-writer-wins", "no-retry", "bare-csv"],
      [
        "must/guest-sees-nothing-at-first",
        "must/guest-search-hides",
        "must/invite-once",
        "must/no-circles",
        "must/stale-version",
        "must/two-at-once",
        "must/hook-retries",
        "must/csv-out-quotes",
      ],
    ],
    [
      ["anyone-admin", "done-while-blocked", "no-lock", "inline-files", "total-is-page"],
      [
        "must/member-cannot-change-roles",
        "must/blocked-cannot-finish",
        "must/bulk-keeps-rules",
        "must/wrong-password-locks",
        "must/file-not-run",
        "must/pages",
      ],
    ],
    [
      ["really-gone", "old-assignee-lost", "reads-for-others"],
      ["must/trash-lists", "must/old-assignee-kept", "must/notice-only-own"],
    ],
    [["forgets"], ["must/restart-keeps-data", "restart/keeps-files"]],
  ])(
    "反向：网站有 %s 这些毛病，都查得出来",
    async (faults, names) => {
      expect(wrong(await checked(...faults))).toEqual(expect.arrayContaining(names));
    },
    120_000,
  );
});
