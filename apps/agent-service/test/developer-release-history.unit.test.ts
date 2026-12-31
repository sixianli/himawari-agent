import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commitOfRelease,
  mergedNotLive,
  readReleaseHistory,
} from "../src/developer-screens/release-history.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const sha = (digit: string) => digit.repeat(40);

async function history(main: object | string | null, deploys: string | null) {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-release-history-"));
  directories.push(directory);
  if (main !== null)
    await writeFile(
      path.join(directory, "main.json"),
      typeof main === "string" ? main : JSON.stringify(main),
    );
  if (deploys !== null) await writeFile(path.join(directory, "deploys.jsonl"), deploys);
  return readReleaseHistory(directory, "Asia/Tokyo");
}

const MAIN = {
  schema: "himawari-main-history.v1",
  since: "2026-12-01T03:00:00.000Z",
  head: sha("5"),
  commits: [
    {
      sha: sha("1"),
      at: "2026-12-01T05:00:00.000Z",
      pr: 1,
      title: "partial day",
      deployable: true,
    },
    {
      sha: sha("2"),
      at: "2026-12-01T15:30:00.000Z",
      pr: 2,
      title: "tokyo 12-02 first",
      deployable: true,
    },
    {
      sha: sha("3"),
      at: "2026-12-02T14:59:00.000Z",
      pr: 3,
      title: "tokyo 12-02 second",
      deployable: false,
    },
    {
      sha: sha("4"),
      at: "2026-12-02T15:00:00.000Z",
      pr: null,
      title: "tokyo 12-03 first",
      deployable: true,
    },
    { sha: sha("5"), at: "2026-12-02T16:00:00.000Z", pr: 5, title: "docs", deployable: false },
    { sha: "not-a-sha", at: "2026-12-02T16:00:00.000Z", pr: 6, title: "broken", deployable: true },
  ],
  releases: { "2026-12-02-manual": sha("2"), broken: "xyz" },
};

describe("developer release history", () => {
  it("numbers thousands of merges without building a date format for each one", async () => {
    const commits = Array.from({ length: 2000 }, (_, index) => ({
      sha: index.toString(16).padStart(40, "0"),
      at: new Date(Date.parse("2026-12-02T00:00:00.000Z") + index * 60_000).toISOString(),
      pr: index,
      title: "merge",
      deployable: true,
    }));
    let built = 0;
    vi.stubGlobal("Intl", {
      DateTimeFormat: new Proxy(Intl.DateTimeFormat, {
        construct(format, input) {
          built += 1;
          return Reflect.construct(format, input);
        },
      }),
    });
    try {
      const read = await history({ ...MAIN, commits }, null);
      expect(read.commits).toHaveLength(2000);
      expect(read.commits.at(-1)?.version).toBe("2026.1203.1100");
      expect(built).toBeLessThanOrEqual(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("numbers merges by owner-local day only for days fully after the window start", async () => {
    const read = await history(MAIN, null);
    expect(read.commits.map((commit) => [commit.pr, commit.version])).toEqual([
      [1, null],
      [2, "2026.1202.1"],
      [3, "2026.1202.2"],
      [null, "2026.1203.1"],
      [5, "2026.1203.2"],
    ]);
    expect(read.releases).toEqual({ "2026-12-02-manual": sha("2") });
  });

  it("finds a release's commit by its recorded name or its commit suffix", async () => {
    const read = await history(MAIN, null);
    expect(commitOfRelease(read, "2026-12-02-manual")?.pr).toBe(2);
    expect(commitOfRelease(read, `2026-12-03-c${sha("4").slice(0, 12)}`)?.pr).toBeNull();
    expect(commitOfRelease(read, `2026-12-03-c${"a".repeat(12)}`)).toBeNull();
    expect(commitOfRelease(read, "2026-12-03-twentieth")).toBeNull();
  });

  it("counts only deployable merges after the live one as merged but not live", async () => {
    const read = await history(MAIN, null);
    expect(mergedNotLive(read, "2026-12-02-manual")).toBe(1);
    expect(mergedNotLive(read, `2026-12-03-c${sha("4").slice(0, 12)}`)).toBe(0);
    expect(mergedNotLive(read, "unknown-release")).toBeNull();
    expect(mergedNotLive(read, null)).toBeNull();
  });

  it("keeps the last record of each deploy run, ordered by finish, and skips broken lines", async () => {
    const attempt = (run: string, finishedAt: string, outcome: string) =>
      JSON.stringify({
        schema: "himawari-deploy-attempt.v1",
        run,
        attempt: 1,
        trigger: "merge",
        startedAt: finishedAt,
        finishedAt,
        commit: null,
        outcome,
        reason: null,
        production: "unchanged",
      });
    const read = await history(
      null,
      [
        attempt("200", "2026-12-02T00:00:00.000Z", "failed"),
        "{not json",
        JSON.stringify({ schema: "other", run: "x", finishedAt: "2026-12-01T00:00:00.000Z" }),
        attempt("100", "2026-12-01T00:00:00.000Z", "deployed"),
        attempt("200", "2026-12-02T01:00:00.000Z", "deployed"),
        "",
      ].join("\n"),
    );
    expect(read.attempts.map((entry) => [entry.run, entry.outcome])).toEqual([
      ["100", "deployed"],
      ["200", "deployed"],
    ]);
    expect(read.commits).toEqual([]);
  });

  it("reads nothing when the files are missing or main.json has another schema", async () => {
    expect(await history(null, null)).toEqual({ commits: [], releases: {}, attempts: [] });
    expect(await history({ ...MAIN, schema: "other" }, null)).toEqual({
      commits: [],
      releases: {},
      attempts: [],
    });
  });
});
