import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computerDiskPaths,
  computerDraftKey,
  computerOwnerKey,
  draftKey,
  parseUserComputerConfig,
  serveUserComputers,
  UserComputerClient,
  UserComputerManager,
} from "../src/index.ts";
import {
  applyPendingChange,
  type DraftPaths,
  draftNews,
  draftPaths,
  dropPendingChange,
  inspectDraft,
  prepareDraftLayers,
  readDraftFile,
  readPendingFile,
  refreshDraft,
  settleDraft,
} from "../src/user-computer/drafts.ts";

const cleanups: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of cleanups.splice(0)) await rm(directory, { recursive: true, force: true });
});

const REPORT = {
  scope: "workspace",
  skipNames: ["node_modules", ".git"],
  limit: 50,
  hashLimitBytes: 1024 * 1024,
};

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function put(root: string, file: string, text: string) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
}

async function layers(): Promise<{ lower: string; paths: DraftPaths }> {
  const root = await mkdtemp(path.join(tmpdir(), "draft-"));
  cleanups.push(root);
  const paths: DraftPaths = {
    root: path.join(root, "draft"),
    upper: path.join(root, "draft", "upper"),
    work: path.join(root, "draft", "work"),
    view: path.join(root, "view"),
    state: path.join(root, "draft", "state.json"),
  };
  const lower = path.join(root, "home");
  for (const directory of [lower, paths.upper, paths.view])
    await mkdir(directory, { recursive: true });
  await writeFile(
    paths.state,
    JSON.stringify({ openedAt: "2026-12-17T00:00:00.000Z", files: {}, settled: {} }),
  );
  return { lower, paths };
}

async function begin(paths: DraftPaths) {
  const marker = path.join(paths.root, "opened");
  if (await stat(marker).catch(() => null)) return;
  await writeFile(marker, "");
  await new Promise((resolve) => setTimeout(resolve, 20));
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

async function edit(
  paths: DraftPaths,
  file: string,
  text: string | null,
  directories: readonly string[] = [],
) {
  await begin(paths);
  for (const directory of directories)
    await mkdir(path.join(paths.upper, directory), { recursive: true });
  if (text === null) {
    await rm(path.join(paths.view, file), { recursive: true, force: true });
    await mkdir(path.dirname(path.join(paths.upper, file)), { recursive: true });
    return;
  }
  await put(paths.view, file, text);
  await put(paths.upper, file, text);
}

async function mirror(lower: string, paths: DraftPaths, file: string, text: string) {
  await put(lower, file, text);
  await put(paths.view, file, text);
}

describe("草稿收进真文件", () => {
  it("改、建、删都收进真文件，并按工作目录报出每个文件改了什么", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/game.html", "line1\nline2\n");
    await mirror(lower, paths, "workspace/old.html", "old\n");
    await mirror(lower, paths, "workspace/keep.txt", "keep\n");
    await edit(paths, "workspace/game.html", "line1\nLINE2\n");
    await edit(paths, "workspace/new.txt", "new\n");
    await edit(paths, "workspace/old.html", null);
    await edit(paths, ".bashrc", "alias x=y\n");

    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });

    expect(result.truncated).toBe(false);
    expect([...result.changes].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      {
        path: "game.html",
        kind: "modified",
        sha256Before: sha("line1\nline2\n"),
        sha256After: sha("line1\nLINE2\n"),
        sizeBytes: 12,
        conflict: false,
        pending: false,
      },
      {
        path: "new.txt",
        kind: "created",
        sha256Before: null,
        sha256After: sha("new\n"),
        sizeBytes: 4,
        conflict: false,
        pending: false,
      },
      {
        path: "old.html",
        kind: "deleted",
        sha256Before: sha("old\n"),
        sha256After: null,
        sizeBytes: 4,
        conflict: false,
        pending: false,
      },
    ]);
    expect(await readFile(path.join(lower, "workspace/game.html"), "utf8")).toBe("line1\nLINE2\n");
    expect(await readFile(path.join(lower, "workspace/new.txt"), "utf8")).toBe("new\n");
    expect(await readFile(path.join(lower, ".bashrc"), "utf8")).toBe("alias x=y\n");
    await expect(stat(path.join(lower, "workspace/old.html"))).rejects.toThrow();
    expect(await readFile(path.join(lower, "workspace/keep.txt"), "utf8")).toBe("keep\n");
  });

  it("同一次调用再收一次，结果原样返回，不重复报", async () => {
    const { lower, paths } = await layers();
    await edit(paths, "workspace/a.txt", "a\n");
    const first = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    const again = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    const next = await settleDraft({ lower, paths, settleId: "call-2", report: REPORT });
    expect(again).toEqual(first);
    expect(first.changes).toHaveLength(1);
    expect(next.changes).toEqual([]);
  });

  it("删掉整个目录，目录里每个文件都报删除", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/dir/a.txt", "a\n");
    await mirror(lower, paths, "workspace/dir/sub/b.txt", "b\n");
    await edit(paths, "workspace/dir", null, ["workspace"]);
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(result.changes.map((change) => [change.path, change.kind]).sort()).toEqual([
      ["dir/a.txt", "deleted"],
      ["dir/sub/b.txt", "deleted"],
    ]);
    await expect(stat(path.join(lower, "workspace/dir"))).rejects.toThrow();
  });

  it("不报跳过的目录和工作目录外的文件，但照样收进去", async () => {
    const { lower, paths } = await layers();
    await edit(paths, "workspace/node_modules/x/index.js", "x\n");
    await edit(paths, ".cache/pip/y", "y\n");
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(result.changes).toEqual([]);
    expect(await readFile(path.join(lower, "workspace/node_modules/x/index.js"), "utf8")).toBe(
      "x\n",
    );
    expect(await readFile(path.join(lower, ".cache/pip/y"), "utf8")).toBe("y\n");
  });

  it("[I-261217-hvc7] 改文件时留的恢复备份和暂存文件照样收进去，但不当成改动报出来", async () => {
    const { lower, paths } = await layers();
    const brief = "global-brief-2026-12-17.html";
    const backup = `workspace/.himawari-recovery/${sha(brief)}-0f2c5a1e-8d7b-4c3a-9e61-2b4d8f0a7c15.bak`;
    await mirror(lower, paths, `workspace/${brief}`, "<p>v1</p>\n");
    await edit(paths, `workspace/${brief}`, "<p>v2</p>\n");
    await edit(paths, backup, "<p>v1</p>\n");
    await edit(paths, ".himawari-trash/old.trash", "gone\n");
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(result.changes.map((change) => change.path)).toEqual([brief]);
    expect(await readFile(path.join(lower, backup), "utf8")).toBe("<p>v1</p>\n");
    expect(await readFile(path.join(lower, ".himawari-trash/old.trash"), "utf8")).toBe("gone\n");
  });

  it("收进去以后别的轮改了同一个文件，这一轮再改时不覆盖，报冲突", async () => {
    const { lower, paths } = await layers();
    await edit(paths, "workspace/a.txt", "mine 1\n");
    await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    await writeFile(path.join(lower, "workspace/a.txt"), "theirs\n");
    await edit(paths, "workspace/a.txt", "mine 2\n");
    const result = await settleDraft({ lower, paths, settleId: "call-2", report: REPORT });
    expect(result.changes).toEqual([
      {
        path: "a.txt",
        kind: "modified",
        sha256Before: sha("theirs\n"),
        sha256After: sha("mine 2\n"),
        sizeBytes: 7,
        conflict: true,
        pending: false,
        newsId: expect.any(String),
      },
    ]);
    expect(await readFile(path.join(lower, "workspace/a.txt"), "utf8")).toBe("theirs\n");
    const later = await settleDraft({ lower, paths, settleId: "call-3", report: REPORT });
    expect(later.changes).toEqual([]);
    expect(await readFile(path.join(lower, "workspace/a.txt"), "utf8")).toBe("theirs\n");
  });

  it("另一轮在这一轮开始后先收进了同一个文件，这一轮没收过它也不覆盖，报冲突", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/hello.txt", "original\n");
    await begin(paths);
    await writeFile(path.join(lower, "workspace/hello.txt"), "from other run\n");
    await tick();
    await edit(paths, "workspace/hello.txt", "from this run\n");
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(result.changes).toMatchObject([
      {
        path: "hello.txt",
        kind: "modified",
        sha256Before: sha("from other run\n"),
        conflict: true,
        pending: false,
      },
    ]);
    expect(await readFile(path.join(lower, "workspace/hello.txt"), "utf8")).toBe(
      "from other run\n",
    );
  });

  it("删目录时里面有别的轮新改过的文件：那个文件留着、报冲突，其余删掉", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/dir/old.txt", "old\n");
    await mirror(lower, paths, "workspace/dir/shared.txt", "v1\n");
    await begin(paths);
    await writeFile(path.join(lower, "workspace/dir/shared.txt"), "v2 from other run\n");
    await tick();
    await edit(paths, "workspace/dir", null, ["workspace"]);
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(
      result.changes.map(({ path: file, kind, conflict }) => [file, kind, conflict]).sort(),
    ).toEqual([
      ["dir/old.txt", "deleted", false],
      ["dir/shared.txt", "deleted", true],
    ]);
    expect(await readFile(path.join(lower, "workspace/dir/shared.txt"), "utf8")).toBe(
      "v2 from other run\n",
    );
    expect(await stat(path.join(lower, "workspace/dir/old.txt")).catch(() => null)).toBeNull();
  });

  it("符号链接原样收进去", async () => {
    const { lower, paths } = await layers();
    await begin(paths);
    await mkdir(path.join(paths.upper, "workspace"), { recursive: true });
    await mkdir(path.join(paths.view, "workspace"), { recursive: true });
    await symlink("target.txt", path.join(paths.upper, "workspace/link"));
    await symlink("target.txt", path.join(paths.view, "workspace/link"));
    const result = await settleDraft({ lower, paths, settleId: "call-1", report: REPORT });
    expect(result.changes.map((change) => [change.path, change.kind])).toEqual([
      ["link", "created"],
    ]);
  });

  it("超过上限只报前面的，并说明有省略", async () => {
    const { lower, paths } = await layers();
    for (const name of ["a", "b", "c"]) await edit(paths, `workspace/${name}.txt`, name);
    const result = await settleDraft({
      lower,
      paths,
      settleId: "call-1",
      report: { ...REPORT, limit: 2 },
    });
    expect(result.changes).toHaveLength(2);
    expect(result.truncated).toBe(true);
    for (const name of ["a", "b", "c"])
      expect(await readFile(path.join(lower, `workspace/${name}.txt`), "utf8")).toBe(name);
  });

  it("草稿名按运行号算，同一轮同一个名", () => {
    expect(draftKey("run:inbox:5a43")).toBe(draftKey("run:inbox:5a43"));
    expect(draftKey("run:inbox:5a43")).not.toBe(draftKey("run:inbox:5daa"));
    expect(draftKey("run:inbox:5a43")).toMatch(/^[a-f0-9]{16}$/);
  });
});

describe("要同意的改动扣在草稿里", () => {
  const HOLD = { modify: ["game.html"], remove: ["game.html", "old.html"] };
  const UNTIL = "2026-12-18T00:00:00.000Z";
  const apply = (lower: string, paths: DraftPaths, file: string) =>
    applyPendingChange({
      lower,
      paths,
      scope: "workspace",
      path: file,
      hashLimitBytes: REPORT.hashLimitBytes,
      timeoutMs: 1000,
    });

  it("[I-261216-l8rv] 删你的文件：真文件一直在，报待同意；点“不要”以后真文件原样", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/old.html", "<p>pvz</p>");
    await edit(paths, "workspace/old.html", null);

    const result = await settleDraft({
      lower,
      paths,
      settleId: "call-rm",
      report: REPORT,
      hold: HOLD,
      pendingUntil: UNTIL,
    });

    expect(result).toEqual({
      changes: [
        {
          path: "old.html",
          kind: "deleted",
          sha256Before: sha("<p>pvz</p>"),
          sha256After: null,
          sizeBytes: 10,
          conflict: false,
          pending: true,
        },
      ],
      truncated: false,
      pendingUntil: UNTIL,
    });
    expect(await readFile(path.join(lower, "workspace/old.html"), "utf8")).toBe("<p>pvz</p>");
    const again = await settleDraft({
      lower,
      paths,
      settleId: "call-next",
      report: REPORT,
      hold: HOLD,
      pendingUntil: UNTIL,
    });
    expect(again).toEqual({ changes: [], truncated: false, pendingUntil: null });

    expect(
      await dropPendingChange({
        lower,
        paths,
        scope: "workspace",
        path: "old.html",
        timeoutMs: 1000,
      }),
    ).toBe(true);
    expect(await readFile(path.join(lower, "workspace/old.html"), "utf8")).toBe("<p>pvz</p>");
    expect(await apply(lower, paths, "old.html")).toEqual({ outcome: "gone", sha256Current: null });
  });

  it("改你的文件：点“同意”才把草稿里那份收进真文件，看得到改后的内容", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/game.html", "v1\n");
    await edit(paths, "workspace/game.html", "v2\n");
    await edit(paths, "workspace/notes.txt", "new\n");

    const result = await settleDraft({
      lower,
      paths,
      settleId: "call-1",
      report: REPORT,
      hold: HOLD,
      pendingUntil: UNTIL,
    });

    expect(
      result.changes.map((change) => [change.path, change.kind, change.pending]).sort(),
    ).toEqual([
      ["game.html", "modified", true],
      ["notes.txt", "created", false],
    ]);
    expect(await readFile(path.join(lower, "workspace/game.html"), "utf8")).toBe("v1\n");
    expect(await readFile(path.join(lower, "workspace/notes.txt"), "utf8")).toBe("new\n");
    expect(
      await readPendingFile({ paths, scope: "workspace", path: "game.html", maxBytes: 2 }),
    ).toEqual({ content: Buffer.from("v2").toString("base64"), truncated: true });

    expect(await apply(lower, paths, "game.html")).toEqual({
      outcome: "applied",
      sha256Current: sha("v2\n"),
    });
    expect(await readFile(path.join(lower, "workspace/game.html"), "utf8")).toBe("v2\n");
  });

  it("反向：发卡以后真文件又被别的轮改过，点“同意”也不覆盖", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/game.html", "v1\n");
    await edit(paths, "workspace/game.html", "draft\n");
    await settleDraft({
      lower,
      paths,
      settleId: "call-1",
      report: REPORT,
      hold: HOLD,
      pendingUntil: UNTIL,
    });
    await tick();
    await put(lower, "workspace/game.html", "someone else\n");

    expect(await apply(lower, paths, "game.html")).toEqual({
      outcome: "changed",
      sha256Current: sha("someone else\n"),
    });
    expect(await readFile(path.join(lower, "workspace/game.html"), "utf8")).toBe("someone else\n");
  });

  it("反向：不在扣留名单里的文件照常当场收进", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/other.html", "a\n");
    await edit(paths, "workspace/other.html", "b\n");
    const result = await settleDraft({
      lower,
      paths,
      settleId: "call-1",
      report: REPORT,
      hold: HOLD,
      pendingUntil: UNTIL,
    });
    expect(result.pendingUntil).toBeNull();
    expect(result.changes.map((change) => change.pending)).toEqual([false]);
    expect(await readFile(path.join(lower, "workspace/other.html"), "utf8")).toBe("b\n");
  });

  it("路径带 .. 的请求被拒", async () => {
    const { lower, paths } = await layers();
    await expect(
      dropPendingChange({ lower, paths, scope: "workspace", path: "../.bashrc", timeoutMs: 1000 }),
    ).rejects.toThrow("DRAFT_PATH_INVALID");
  });
});

const MIB = 1024 * 1024;

const fakeDocker = (log: string) => `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "network" && args[1] === "inspect") {
  process.stdout.write(JSON.stringify({ Internal: true, IPAM: { Config: [{ Gateway: "127.0.0.1", Subnet: "127.0.0.0/8" }] } }));
  process.exit(0);
}
if (args[0] === "container" && args[1] === "inspect") process.exit(1);
process.exit(0);
`;

async function twoRounds(files: Readonly<Record<string, string>>) {
  const root = await mkdtemp(path.join(tmpdir(), "draft-rounds-"));
  cleanups.push(root);
  const lower = path.join(root, "home");
  for (const [file, text] of Object.entries(files)) await put(lower, file, text);
  await tick();
  const round = async (key: string) => {
    const paths: DraftPaths = {
      root: path.join(root, "drafts", key),
      upper: path.join(root, "drafts", key, "upper"),
      work: path.join(root, "drafts", key, "work"),
      view: path.join(root, "views", key),
      state: path.join(root, "drafts", key, "state.json"),
    };
    await prepareDraftLayers(paths, "2026-12-23T00:00:00.000Z");
    for (const [file, text] of Object.entries(files)) await put(paths.view, file, text);
    let calls = 0;
    return {
      paths,
      write: async (file: string, text: string) => {
        await put(paths.view, file, text);
        await put(paths.upper, file, text);
      },
      seen: (file: string) => readFile(path.join(paths.view, file), "utf8").catch(() => null),
      refresh: (heard: readonly string[] = [], othersRunning = false) =>
        refreshDraft({ lower, paths, timeoutMs: 5_000, othersRunning, heard }),
      news: (heard: readonly string[] = [], othersRunning = false) =>
        draftNews({ paths, othersRunning, report: REPORT, heard }),
      settle: (extra: Partial<Parameters<typeof settleDraft>[0]> = {}) =>
        settleDraft({ lower, paths, settleId: `call-${calls++}`, report: REPORT, ...extra }),
    };
  };
  const [mine, theirs] = [await round("mine"), await round("theirs")];
  await tick();
  const real = (file: string) => readFile(path.join(lower, file), "utf8").catch(() => null);
  return { lower, mine, theirs, real };
}

const conflicts = (settled: Awaited<ReturnType<typeof settleDraft>>) =>
  settled.changes.filter((change) => change.conflict).map((change) => change.path);

describe("[I-261223-xkg9] 两轮同时改同一个文件，没存上就绝不当成存上了", () => {
  const PLAN = "workspace/plan.md";

  it("没存上的那份另放一份，草稿换成最新内容；在最新内容上再改一次就存得进去，再撞上仍然每次都报", async () => {
    const { mine, theirs, real } = await twoRounds({ [PLAN]: "start\n" });
    await theirs.write(PLAN, "theirs 1\n");
    await theirs.settle();
    await mine.write(PLAN, "mine 1\n");
    const refused = await mine.settle();
    expect(conflicts(refused)).toEqual(["plan.md"]);
    expect(await real(PLAN)).toBe("theirs 1\n");
    expect(await mine.seen(PLAN)).toBe("theirs 1\n");
    expect(await mine.seen(".himawari-unsaved/workspace/plan.md")).toBe("mine 1\n");

    await mine.write(PLAN, "mine 2, still blind\n");
    const again = await mine.settle();
    expect(conflicts(again)).toEqual(["plan.md"]);
    expect(await real(PLAN)).toBe("theirs 1\n");

    await mine.refresh([again.changes[0]?.newsId ?? ""]);
    await mine.write(PLAN, "theirs 1\nmine 3\n");
    expect(conflicts(await mine.settle())).toEqual([]);
    expect(await real(PLAN)).toBe("theirs 1\nmine 3\n");
  });

  it("两轮同一时刻存同一个文件：只有一份存进去，另一份报没存上", async () => {
    for (let time = 0; time < 20; time++) {
      const { mine, theirs, real } = await twoRounds({ [PLAN]: "start\n" });
      await mine.write(PLAN, "mine\n");
      await theirs.write(PLAN, "theirs\n");
      const [a, b] = await Promise.all([mine.settle(), theirs.settle()]);
      expect([...conflicts(a), ...conflicts(b)]).toEqual(["plan.md"]);
      expect(await real(PLAN)).toBe(conflicts(a).length === 0 ? "mine\n" : "theirs\n");
    }
  });

  it("大到不算指纹的文件，这一轮存过以后别的轮又改了，也不覆盖", async () => {
    const big = "workspace/big.csv";
    const { mine, theirs, real } = await twoRounds({ [big]: "start, long enough\n" });
    const report = { ...REPORT, hashLimitBytes: 4 };
    await mine.write(big, "mine 1, long enough\n");
    expect(conflicts(await mine.settle({ report }))).toEqual([]);
    await theirs.refresh();
    await theirs.refresh((await theirs.news()).latest.map(({ id }) => id));
    await theirs.write(big, "theirs, long enough\n");
    expect(conflicts(await theirs.settle({ report }))).toEqual([]);
    await mine.write(big, "mine 2, long enough\n");
    expect(conflicts(await mine.settle({ report }))).toEqual(["big.csv"]);
    expect(await real(big)).toBe("theirs, long enough\n");
  });

  it("工作目录外、跳过的目录里、超出上限的，没存上也都报出来", async () => {
    const files = [
      ".config/tool.ini",
      "workspace/node_modules/tool.js",
      "workspace/a.md",
      "workspace/b.md",
    ];
    const { mine, theirs, real } = await twoRounds(
      Object.fromEntries(files.map((file) => [file, "start\n"])),
    );
    for (const file of files) {
      await theirs.write(file, "theirs\n");
      await mine.write(file, "mine\n");
    }
    await theirs.settle();
    const refused = await mine.settle({ report: { ...REPORT, limit: 3 } });
    expect(conflicts(refused)).toHaveLength(3);
    expect(refused.unsavedBeyond).toBe(1);
    expect(conflicts(refused)).toContain("~/.config/tool.ini");
    for (const file of files) expect(await real(file)).toBe("theirs\n");
  });

  it("别的轮存好的文件，下一条命令前换进草稿；模型听说以后再改才存得进去，没听说就改仍算没存上", async () => {
    const tool = "workspace/node_modules/tool.js";
    const { mine, theirs, real } = await twoRounds({ [PLAN]: "start\n", [tool]: "start\n" });
    await theirs.write(PLAN, "theirs\n");
    await theirs.write(tool, "theirs\n");
    await theirs.settle();
    await mine.refresh();
    expect(await mine.seen(PLAN)).toBe("theirs\n");
    const { latest, waiting } = await mine.news();
    expect(latest).toEqual([{ path: "plan.md", id: expect.any(String) }]);
    expect(waiting).toEqual([]);
    const heard = latest.map(({ id }) => id);
    expect(await mine.news(heard)).toEqual({ latest: [], waiting: [] });

    await mine.write(PLAN, "mine, blind\n");
    await mine.write(tool, "installed again\n");
    expect(conflicts(await mine.settle())).toEqual(["plan.md"]);
    expect(await real(tool)).toBe("installed again\n");

    await mine.refresh((await mine.news()).latest.map(({ id }) => id));
    await mine.write(PLAN, "theirs\nmine\n");
    expect(conflicts(await mine.settle())).toEqual([]);
    expect(await real(PLAN)).toBe("theirs\nmine\n");
    expect(await theirs.news()).toEqual({ latest: [], waiting: [] });
    await theirs.refresh();
    expect(await theirs.seen(PLAN)).toBe("theirs\nmine\n");
  });

  it("听说之前就写下、还没收的改动，不因为后来听说了就当成知情", async () => {
    const { mine, theirs, real } = await twoRounds({ [PLAN]: "start\n" });
    await theirs.write(PLAN, "theirs\n");
    await theirs.settle();
    await mine.refresh();
    const heard = (await mine.news()).latest.map(({ id }) => id);
    await mine.write(PLAN, "mine, from an older command\n");
    await mine.refresh(heard);
    expect(conflicts(await mine.settle())).toEqual(["plan.md"]);
    expect(await real(PLAN)).toBe("theirs\n");
  });

  it("这一轮还有命令在跑：先不换文件，照样报没存上；命令结束后换成最新那份再告诉一次", async () => {
    const { mine, theirs, real } = await twoRounds({ [PLAN]: "start\n" });
    await theirs.write(PLAN, "theirs\n");
    await theirs.settle();
    await mine.refresh([], true);
    expect(await mine.seen(PLAN)).toBe("start\n");
    expect((await mine.news([], true)).waiting.map((item) => item.path)).toEqual(["plan.md"]);
    await mine.write(PLAN, "mine\n");
    const refused = await mine.settle({ othersRunning: true });
    expect(conflicts(refused)).toEqual(["plan.md"]);
    expect(refused.unsavedWaits).toBe(true);
    expect(refused.changes[0]?.newsId).toBeUndefined();
    expect(await mine.seen(PLAN)).toBe("mine\n");
    await mine.refresh();
    expect(await mine.seen(PLAN)).toBe("theirs\n");
    expect(await mine.seen(".himawari-unsaved/workspace/plan.md")).toBe("mine\n");
    expect((await mine.news()).latest.map((item) => item.path)).toEqual(["plan.md"]);
    expect(await real(PLAN)).toBe("theirs\n");
  });

  it("只改了权限也存进去；反向：什么都没改就什么都不报", async () => {
    const { lower, mine } = await twoRounds({ "workspace/run.sh": "echo hi\n" });
    await mine.write("workspace/run.sh", "echo hi\n");
    for (const root of [mine.paths.view, mine.paths.upper])
      await chmod(path.join(root, "workspace/run.sh"), 0o755);
    expect((await mine.settle()).changes).toEqual([]);
    expect((await stat(path.join(lower, "workspace/run.sh"))).mode & 0o777).toBe(0o755);
    expect((await mine.settle()).changes).toEqual([]);
  });

  it("用户说不要的改动，下一步不再提一次", async () => {
    const { lower, mine, real } = await twoRounds({ [PLAN]: "start\n" });
    const hold = { modify: ["plan.md"], remove: ["plan.md"] };
    await mine.write(PLAN, "not wanted\n");
    expect((await mine.settle({ hold })).changes).toMatchObject([{ pending: true }]);
    await dropPendingChange({
      lower,
      paths: mine.paths,
      scope: "workspace",
      path: "plan.md",
      timeoutMs: 5_000,
    });
    expect((await mine.settle({ hold })).changes).toEqual([]);
    await mine.refresh();
    expect(await mine.seen(PLAN)).toBe("start\n");
    expect(await real(PLAN)).toBe("start\n");
  });
});

async function computersOverSocket() {
  const directory = await mkdtemp(path.join(tmpdir(), "draft-computer-"));
  cleanups.push(directory);
  const executable = path.join(directory, "docker");
  const log = path.join(directory, "docker.jsonl");
  await writeFile(executable, fakeDocker(log));
  await chmod(executable, 0o755);
  const stateDirectory = path.join(directory, "state");
  const config = parseUserComputerConfig({
    schemaVersion: "user-computers.v1",
    docker: { executable, host: null },
    runtime: "runc",
    image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
    stateDirectory,
    socket: { path: path.join(directory, "computers.sock"), groupId: 0 },
    disk: { mode: "directory", sizeBytes: 64 * MIB, draftSizeBytes: 64 * MIB },
    resources: { memoryBytes: 256 * MIB, cpus: 1, maxProcesses: 64 },
    admission: { startBytes: MIB, reserveBytes: MIB, waitMs: 1000, pollMs: 100 },
    idle: {
      stopAfterMs: 900_000,
      browserStopAfterMs: 259_200_000,
      checkIntervalMs: 60_000,
      staleAfterMs: 2_592_000_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 10_000,
    stopGraceSeconds: 1,
    beforeStop: null,
    hostPaths: { runtimeRoots: [], seedRoots: [] },
  });
  const manager = new UserComputerManager(config, {
    availableMemoryBytes: async () => 64 * 1024 * MIB,
  });
  const socketPath = path.join(directory, "client.sock");
  const server: Server = await serveUserComputers(manager, socketPath);
  closers.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await manager.close();
  });
  const ownerKey = computerOwnerKey("owner-1");
  return {
    client: new UserComputerClient(socketPath),
    home: computerDiskPaths(stateDirectory, ownerKey).home,
    draft: (run: string) => draftPaths(stateDirectory, ownerKey, draftKey(run)),
    dockerCalls: async () =>
      (await readFile(log, "utf8").catch(() => ""))
        .split("\\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
  };
}

describe("草稿经客户端、服务端和电脑管理收进真文件", () => {
  const input = (run: string, settleId: string) => ({
    ownerId: "owner-1",
    draft: run,
    settleId,
    report: REPORT,
  });

  it("这一轮写的文件收进主人家目录，轮结束时删掉草稿电脑和草稿层", async () => {
    const { client, home, draft, dockerCalls } = await computersOverSocket();
    const paths = draft("run-1");
    await prepareDraftLayers(paths, "2026-12-17T00:00:00.000Z");
    await tick();
    await put(paths.upper, "workspace/garden.html", "<p>v1</p>");
    await put(paths.view, "workspace/garden.html", "<p>v1</p>");

    const settled = await client.settleDraft(input("run-1", "step-1"));
    expect(settled).toEqual({
      changes: [
        {
          path: "garden.html",
          kind: "created",
          sha256Before: null,
          sha256After: sha("<p>v1</p>"),
          sizeBytes: 9,
          conflict: false,
          pending: false,
        },
      ],
      truncated: false,
      pendingUntil: null,
    });
    expect(await readFile(path.join(home, "workspace/garden.html"), "utf8")).toBe("<p>v1</p>");

    expect(await client.closeDraft(input("run-1", "run-end"))).toEqual({
      changes: [],
      truncated: false,
      pendingUntil: null,
    });
    expect(await stat(paths.root).catch(() => null)).toBeNull();
    expect(await dockerCalls()).toContainEqual([
      "container",
      "rm",
      "--force",
      `himawari-computer-${computerDraftKey("owner-1", "run-1")}`,
    ]);
    expect(await readFile(path.join(home, "workspace/garden.html"), "utf8")).toBe("<p>v1</p>");
  }, 20_000);

  it("轮结束时还有待同意的改动：删掉草稿电脑，草稿层留着；同意后收进真文件、草稿层才删", async () => {
    const { client, home, draft, dockerCalls } = await computersOverSocket();
    const paths = draft("run:inbox:5a43");
    await put(home, "workspace/plants.html", "<p>v1</p>");
    await prepareDraftLayers(paths, "2026-12-17T00:00:00.000Z");
    await tick();
    await put(paths.view, "workspace/plants.html", "<p>v2</p>");
    await put(paths.upper, "workspace/plants.html", "<p>v2</p>");
    const hold = { modify: ["plants.html"], remove: ["plants.html"] };

    const closed = await client.closeDraft({ ...input("run:inbox:5a43", "run-end"), hold });
    expect(closed.changes.map((change) => [change.path, change.pending])).toEqual([
      ["plants.html", true],
    ]);
    expect(Date.parse(closed.pendingUntil ?? "")).toBeGreaterThan(Date.now());
    expect(await readFile(path.join(home, "workspace/plants.html"), "utf8")).toBe("<p>v1</p>");
    expect(await stat(paths.root).catch(() => null)).not.toBeNull();
    expect(await stat(paths.view).catch(() => null)).toBeNull();
    expect(await dockerCalls()).toContainEqual([
      "container",
      "rm",
      "--force",
      `himawari-computer-${computerDraftKey("owner-1", "run:inbox:5a43")}`,
    ]);

    const change = {
      ownerId: "owner-1",
      draft: "run:inbox:5a43",
      scope: "workspace",
      path: "plants.html",
    };
    expect(await client.readDraftChange({ ...change, maxBytes: 1024 })).toEqual({
      content: Buffer.from("<p>v2</p>").toString("base64"),
      truncated: false,
    });
    expect(await client.applyDraftChange({ ...change, hashLimitBytes: 1024 })).toEqual({
      outcome: "applied",
      sha256Current: sha("<p>v2</p>"),
    });
    expect(await readFile(path.join(home, "workspace/plants.html"), "utf8")).toBe("<p>v2</p>");
    expect(await stat(paths.root).catch(() => null)).toBeNull();
    expect(await client.dropDraftChange(change)).toEqual({ dropped: false });
  }, 20_000);

  it("[I-261223-xkg9] 两轮经同一个电脑管理先后存同一个文件：后一轮报没存上，并能问到哪些文件变了", async () => {
    const { client, home, draft } = await computersOverSocket();
    await put(home, "workspace/plan.md", "start");
    for (const run of ["run-a", "run-b"])
      await prepareDraftLayers(draft(run), "2026-12-23T00:00:00.000Z");
    await tick();
    for (const run of ["run-a", "run-b"])
      for (const root of [draft(run).view, draft(run).upper])
        await put(root, "workspace/plan.md", run);
    expect(conflicts(await client.settleDraft(input("run-a", "step-1")))).toEqual([]);
    const refused = await client.settleDraft(input("run-b", "step-1"));
    expect(conflicts(refused)).toEqual(["plan.md"]);
    expect(await readFile(path.join(home, "workspace/plan.md"), "utf8")).toBe("run-a");
    const question = {
      ownerId: "owner-1",
      draft: "run-b",
      report: { scope: REPORT.scope, skipNames: REPORT.skipNames, limit: 5 },
    };
    const { latest } = await client.readDraftNews({ ...question, heard: [] });
    expect(latest).toEqual([{ path: "plan.md", id: refused.changes[0]?.newsId }]);
    expect(await client.readDraftNews({ ...question, heard: latest.map(({ id }) => id) })).toEqual({
      latest: [],
      waiting: [],
    });
    await expect(
      client.readDraftNews({ ...question, heard: [1] as unknown as string[] }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
  }, 20_000);

  it("没开过草稿的轮收进时什么都不报", async () => {
    const { client } = await computersOverSocket();
    expect(await client.settleDraft(input("run-never", "step-1"))).toEqual({
      changes: [],
      truncated: false,
      pendingUntil: null,
    });
  }, 20_000);

  it("草稿记录坏了时报草稿收进失败，原样传到客户端", async () => {
    const { client, draft } = await computersOverSocket();
    const paths = draft("run-2");
    await prepareDraftLayers(paths, "2026-12-17T00:00:00.000Z");
    await writeFile(paths.state, "{");
    await expect(client.settleDraft(input("run-2", "step-1"))).rejects.toMatchObject({
      code: "COMPUTER_DRAFT_FAILED",
    });
  }, 20_000);
});

describe("试跑的草稿只看不收", () => {
  it("报出建了什么、改了什么、删了什么，真文件一个都不动", async () => {
    const { lower, paths } = await layers();
    await mirror(lower, paths, "workspace/plan.md", "old\n");
    await mirror(lower, paths, "workspace/gone/a.txt", "a\n");
    await mirror(lower, paths, "workspace/gone/b.txt", "bb\n");
    await mirror(lower, paths, "workspace/same.txt", "same\n");
    await edit(paths, "workspace/plan.md", "new plan\n");
    await edit(paths, "workspace/out/report.md", "# report\n");
    await edit(paths, "workspace/same.txt", "same\n");
    await edit(paths, "workspace/gone", null);
    await edit(paths, "workspace/node_modules/x/index.js", "x\n");
    await edit(paths, ".bashrc", "alias x=y\n");

    expect(await inspectDraft({ lower, paths, report: REPORT })).toEqual({
      changes: [
        { path: "gone/a.txt", kind: "deleted", sha256: null, sizeBytes: 2 },
        { path: "gone/b.txt", kind: "deleted", sha256: null, sizeBytes: 3 },
        { path: "out/report.md", kind: "created", sha256: sha("# report\n"), sizeBytes: 9 },
        { path: "plan.md", kind: "modified", sha256: sha("new plan\n"), sizeBytes: 9 },
      ],
      truncated: false,
    });
    expect(await readFile(path.join(lower, "workspace/plan.md"), "utf8")).toBe("old\n");
    expect(await readFile(path.join(lower, "workspace/gone/a.txt"), "utf8")).toBe("a\n");
    expect(await stat(path.join(lower, "workspace/out")).catch(() => null)).toBeNull();
    expect(await inspectDraft({ lower, paths, report: { ...REPORT, limit: 1 } })).toMatchObject({
      changes: [{ path: "gone/a.txt" }],
      truncated: true,
    });
  });

  it("试跑期间别的任务建了文件又改了一遍，都不算成试跑改的；试跑自己写的、自己删的照样报", async () => {
    const { lower, theirs } = await twoRounds({ "workspace/plan.md": "start\n" });
    const drafts = path.dirname(theirs.paths.root);
    const root = path.join(drafts, "trial");
    const paths: DraftPaths = {
      root,
      upper: path.join(root, "upper"),
      work: path.join(root, "work"),
      view: path.join(root, "upper"),
      state: path.join(root, "state.json"),
    };
    await prepareDraftLayers(paths, "2026-12-23T00:00:00.000Z");
    await theirs.write("workspace/theirs.md", "first\n");
    await theirs.settle();
    await refreshDraft({ lower, paths, timeoutMs: 5_000, othersRunning: false });
    expect(await readFile(path.join(paths.upper, "workspace/theirs.md"), "utf8")).toBe("first\n");
    await theirs.write("workspace/theirs.md", "second\n");
    await theirs.write("workspace/late.md", "late\n");
    await theirs.settle();
    await put(paths.upper, "workspace/report.md", "# report\n");

    expect(await inspectDraft({ lower, paths, report: REPORT })).toEqual({
      changes: [
        { path: "plan.md", kind: "deleted", sha256: null, sizeBytes: 6 },
        { path: "report.md", kind: "created", sha256: sha("# report\n"), sizeBytes: 9 },
      ],
      truncated: false,
    });
    expect(await readFile(path.join(lower, "workspace/theirs.md"), "utf8")).toBe("second\n");
  });

  it("读草稿里的文件不跟着链接走出草稿", async () => {
    const { lower, paths } = await layers();
    await edit(paths, "workspace/report.md", "0123456789");
    await put(path.dirname(lower), "outside/secret.txt", "secret");
    await symlink(
      path.join(path.dirname(lower), "outside"),
      path.join(paths.upper, "workspace/up"),
    );
    await symlink(
      path.join(path.dirname(lower), "outside/secret.txt"),
      path.join(paths.upper, "workspace/direct.txt"),
    );
    const read = (file: string, maxBytes = 1024) =>
      readDraftFile({ paths, scope: "workspace", path: file, maxBytes });
    expect(await read("report.md", 4)).toEqual({
      content: Buffer.from("0123").toString("base64"),
      truncated: true,
    });
    expect(await read("up/secret.txt")).toEqual({ content: null, truncated: false });
    expect(await read("direct.txt")).toEqual({ content: null, truncated: false });
    await expect(read("../../outside/secret.txt")).rejects.toThrow("DRAFT_PATH_INVALID");
  });

  it("经客户端看完再丢掉：先停草稿电脑，丢掉以后真文件和原来一样，收进真文件的请求一律拒绝", async () => {
    const { client, home, draft, dockerCalls } = await computersOverSocket();
    const bin = await mkdtemp(path.join(tmpdir(), "draft-bin-"));
    cleanups.push(bin);
    await writeFile(path.join(bin, "mount"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const before = process.env["PATH"];
    process.env["PATH"] = `${bin}:${before}`;
    closers.push(async () => {
      process.env["PATH"] = before;
    });
    const trial = "trial:thread:trial:1";
    const paths = draft(trial);
    await put(home, "workspace/plan.md", "old");
    await prepareDraftLayers(paths, "2026-12-22T00:00:00.000Z");
    await tick();
    await put(paths.view, "workspace/plan.md", "new");
    await put(paths.upper, "workspace/plan.md", "new");

    const scope = { ownerId: "owner-1", draft: trial };
    for (const attempt of [
      client.settleDraft({ ...scope, settleId: "step-1", report: REPORT }),
      client.closeDraft({ ...scope, settleId: "run-end", report: REPORT }),
    ])
      await expect(attempt).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
    expect(await client.inspectTrialDraft({ ...scope, report: REPORT })).toEqual({
      changes: [{ path: "plan.md", kind: "modified", sha256: sha("new"), sizeBytes: 3 }],
      truncated: false,
    });
    expect(await dockerCalls()).toContainEqual([
      "container",
      "rm",
      "--force",
      `himawari-computer-${computerDraftKey("owner-1", trial)}`,
    ]);
    expect(
      await client.readTrialDraftFile({
        ...scope,
        scope: "workspace",
        path: "plan.md",
        maxBytes: 1024,
      }),
    ).toEqual({ content: Buffer.from("new").toString("base64"), truncated: false });
    expect(await client.dropTrialDraft(scope)).toEqual({ dropped: true });
    expect(await stat(paths.root).catch(() => null)).toBeNull();
    expect(await readFile(path.join(home, "workspace/plan.md"), "utf8")).toBe("old");
    expect(await client.dropTrialDraft(scope)).toEqual({ dropped: false });
    expect(await client.inspectTrialDraft({ ...scope, report: REPORT })).toEqual({
      changes: [],
      truncated: false,
    });
    await expect(
      client.inspectTrialDraft({ ownerId: "owner-1", draft: "run-1", report: REPORT }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
  }, 20_000);
});
