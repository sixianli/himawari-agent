import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAdrNumberClaims,
  claimsFromPullFiles,
  findClaimConflicts,
} from "../../scripts/adr-number-claims.mjs";
import { nextAdrNumber } from "../../scripts/new-adr.mjs";

const MAIN_ON_2026_12_17 = [
  "docs/adr/0339-the-main-thread-keeps-its-prompt-cache-warm-and-sent-history-stays-put.md",
  "docs/adr/0341-himawari-reviews-your-whole-situation-on-times-she-sets-herself.md",
];
const SHARDS = {
  pr: 1387,
  number: "0342",
  file: "docs/adr/0342-integration-tests-split-by-measured-time.md",
};
const ROUND_TITLES = {
  pr: 1388,
  number: "0342",
  file: "docs/adr/0342-old-rounds-get-their-titles-from-a-background-job-of-their-own.md",
};
const SUNFLOWER_0342 = {
  pr: 1389,
  number: "0342",
  file: "docs/adr/0342-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md",
};
const IMPLEMENTATION_GATE = {
  pr: 1390,
  number: "0342",
  file: "docs/adr/0342-every-adr-decision-is-mapped-to-code-or-a-dated-gap.md",
};

function conflicts(claim, others) {
  return findClaimConflicts({
    pr: claim.pr,
    claims: [claim],
    mainFiles: MAIN_ON_2026_12_17,
    others,
  });
}

describe("ADR numbers claimed by open pull requests", () => {
  it("blocks each of the 2026-12-17 ADRs that took 0342 after PR 1387 had it", () => {
    const today = [SHARDS, ROUND_TITLES, SUNFLOWER_0342, IMPLEMENTATION_GATE];
    expect(conflicts(SHARDS, today)).toEqual([]);
    expect(conflicts(ROUND_TITLES, today)).toEqual([
      `ADR_NUMBER_CLAIMED 0342 本 PR #1388 新加的 ${ROUND_TITLES.file} 和先开的 PR #1387 新加的 ${SHARDS.file} 同号`,
    ]);
    expect(conflicts(SUNFLOWER_0342, today)).toHaveLength(2);
    const gate = conflicts(IMPLEMENTATION_GATE, today);
    expect(gate).toHaveLength(3);
    expect(gate.map((error) => /先开的 PR #(\d+)/.exec(error)[1])).toEqual([
      "1387",
      "1388",
      "1389",
    ]);
  });

  it("blocks the multi-user ADR that took 0343 after PR 1389 renamed its sunflower ADR to 0343", () => {
    const sunflower = {
      pr: 1389,
      number: "0343",
      file: "docs/adr/0343-the-chat-top-himawari-becomes-a-truer-sunflower-that-shows-its-state-with-light.md",
    };
    const multiUser = {
      pr: 1391,
      number: "0343",
      file: "docs/adr/0343-many-people-share-one-service-each-keeps-own-database.md",
    };
    expect(conflicts(multiUser, [sunflower])).toHaveLength(1);
  });

  it("blocks the 2026-12-16 rounds-page ADR that took 0336 after PR 1327 had it", () => {
    const iphoneCheck = {
      pr: 1327,
      number: "0336",
      file: "docs/adr/0336-main-reruns-the-iphone-check-once-a-night-not-after-every-merge.md",
    };
    const roundsPage = {
      pr: 1328,
      number: "0336",
      file: "docs/adr/0336-one-rounds-page-lists-everything-the-task-did.md",
    };
    expect(conflicts(roundsPage, [iphoneCheck, roundsPage])).toHaveLength(1);
    expect(conflicts(iphoneCheck, [iphoneCheck, roundsPage])).toEqual([]);
  });

  it("blocks a number that main already uses for another ADR", () => {
    const late = { pr: 1400, number: "0341", file: "docs/adr/0341-something-else.md" };
    expect(conflicts(late, [])).toEqual([
      `ADR_NUMBER_ON_MAIN 0341 本 PR #1400 新加的 ${late.file} 和 main 上已有的 ${MAIN_ON_2026_12_17[1]} 同号`,
    ]);
  });

  it("does not count the same ADR file carried by two pull requests as a collision", () => {
    expect(conflicts({ ...ROUND_TITLES, pr: 1395 }, [ROUND_TITLES])).toEqual([]);
  });

  it("counts only files a pull request adds, renames or copies into docs/adr", () => {
    expect(
      claimsFromPullFiles(7, [
        { status: "added", filename: SHARDS.file },
        { status: "renamed", filename: SUNFLOWER_0342.file },
        { status: "modified", filename: MAIN_ON_2026_12_17[0] },
        { status: "removed", filename: ROUND_TITLES.file },
        { status: "added", filename: "docs/adr/README.md" },
      ]).map((claim) => claim.file),
    ).toEqual([SHARDS.file, SUNFLOWER_0342.file]);
  });
});

describe("next ADR number", () => {
  it("would have given each of the four 2026-12-17 ADRs its own number", () => {
    const seen = { mainHistory: MAIN_ON_2026_12_17, local: [], branches: [], openPulls: [] };
    const numbers = [];
    for (let index = 0; index < 4; index += 1) {
      const number = nextAdrNumber(seen);
      numbers.push(number);
      seen.openPulls = [...seen.openPulls, `docs/adr/${number}-taken.md`];
    }
    expect(numbers).toEqual(["0342", "0343", "0344", "0345"]);
  });

  it("skips numbers that only ever existed in main's history, in a branch or in a local file", () => {
    expect(
      nextAdrNumber({
        local: ["0350-local-draft.md", "README.md"],
        mainHistory: ["docs/adr/0360-deleted-later.md"],
        branches: ["docs/adr/0355-pushed-without-pr.md"],
        openPulls: [],
      }),
    ).toBe("0361");
  });
});

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "adr-claims-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function fakeGitHub(routes) {
  const server = createServer((request, response) => {
    const body = routes[request.url];
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" });
    response.end(JSON.stringify(body ?? { message: "Not Found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function run(script, args, options) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], options);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function filesPage(files) {
  return files.map(([status, filename]) => ({ status, filename }));
}

describe("command line entries", () => {
  it("ci check exits 1 for PR 1388 because PR 1387 already added an ADR 0342, reading every page of files", async () => {
    const manyFiles = Array.from({ length: 100 }, (_, index) => [
      "modified",
      `src/file-${index}.ts`,
    ]);
    const api = await fakeGitHub({
      "/repos/o/r/pulls/1388/files?per_page=100&page=1": filesPage(manyFiles),
      "/repos/o/r/pulls/1388/files?per_page=100&page=2": filesPage([["added", ROUND_TITLES.file]]),
      "/repos/o/r/pulls?state=open&per_page=100&page=1": [{ number: 1387 }, { number: 1388 }],
      "/repos/o/r/pulls/1387/files?per_page=100&page=1": filesPage([["added", SHARDS.file]]),
      "/repos/o/r": { default_branch: "main" },
      "/repos/o/r/contents/docs/adr?ref=main": MAIN_ON_2026_12_17.map((path) => ({ path })),
    });
    const directory = temporaryDirectory();
    const eventPath = join(directory, "event.json");
    const environment = (number) => {
      writeFileSync(eventPath, JSON.stringify({ pull_request: { number } }));
      return {
        ...process.env,
        GITHUB_API_URL: api,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_EVENT_PATH: eventPath,
        GH_TOKEN: "unused",
      };
    };
    const script = fileURLToPath(new URL("../../scripts/adr-number-claims.mjs", import.meta.url));
    const blocked = await run(script, [], { env: environment(1388), cwd: directory });
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain("ADR_NUMBER_CLAIMED 0342 本 PR #1388");
    expect(blocked.stderr).toContain("npm run adr:new");
  });

  it("ci check passes the pull request that claimed the number first and fails when GitHub cannot be read", async () => {
    const api = await fakeGitHub({
      "/repos/o/r/pulls/1387/files?per_page=100&page=1": filesPage([["added", SHARDS.file]]),
      "/repos/o/r/pulls?state=open&per_page=100&page=1": [{ number: 1387 }, { number: 1388 }],
      "/repos/o/r/pulls/1388/files?per_page=100&page=1": filesPage([["added", ROUND_TITLES.file]]),
      "/repos/o/r": { default_branch: "main" },
      "/repos/o/r/contents/docs/adr?ref=main": MAIN_ON_2026_12_17.map((path) => ({ path })),
    });
    const directory = temporaryDirectory();
    const eventPath = join(directory, "event.json");
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 1387 } }));
    const first = await checkAdrNumberClaims({ api, token: "", repository: "o/r", eventPath });
    expect(first.errors).toEqual([]);
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 1399 } }));
    const unreadable = await checkAdrNumberClaims({ api, token: "", repository: "o/r", eventPath });
    expect(unreadable.errors[0]).toMatch(/^ADR_CLAIM_UNAVAILABLE /);
  });

  it("adr:new writes the next free number after main, its history, remote branches and open pull requests", async () => {
    const directory = temporaryDirectory();
    const git = (cwd, ...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    const origin = join(directory, "origin");
    mkdirSync(join(origin, "docs/adr"), { recursive: true });
    git(origin, "init", "-q", "-b", "main");
    writeFileSync(join(origin, "docs/adr", "0341-on-main.md"), "# ADR 0341：x\n");
    writeFileSync(join(origin, "docs/adr", "0342-deleted-later.md"), "# ADR 0342：x\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "main");
    git(origin, "rm", "-q", "docs/adr/0342-deleted-later.md");
    git(origin, "commit", "-qm", "delete");
    git(origin, "checkout", "-qb", "pushed-without-pr");
    writeFileSync(join(origin, "docs/adr", "0343-on-a-branch.md"), "# ADR 0343：x\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "branch");
    git(origin, "checkout", "-q", "--orphan", "state-only");
    git(origin, "rm", "-rqf", ".");
    writeFileSync(join(origin, "state.json"), "{}\n");
    git(origin, "add", ".");
    git(origin, "commit", "-qm", "state");
    git(origin, "checkout", "-q", "main");
    const clone = join(directory, "clone");
    git(directory, "clone", "-q", origin, clone);
    const api = await fakeGitHub({
      "/repos/o/r/pulls?state=open&per_page=100&page=1": [{ number: 9 }],
      "/repos/o/r/pulls/9/files?per_page=100&page=1": filesPage([
        ["added", "docs/adr/0344-in-an-open-pr.md"],
      ]),
    });
    const created = await run(
      fileURLToPath(new URL("../../scripts/new-adr.mjs", import.meta.url)),
      ["next-thing", "下一个决定"],
      {
        cwd: clone,
        env: { ...process.env, GITHUB_API_URL: api, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "unused" },
      },
    );
    expect(created.stderr).toBe("");
    expect(created.status).toBe(0);
    const text = readFileSync(join(clone, "docs/adr/0345-next-thing.md"), "utf8");
    expect(text).toContain("# ADR 0345：下一个决定");
    expect(text).toContain("decision_status: proposed");
  });
});
