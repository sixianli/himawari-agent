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
  draftPaths,
  dropPendingChange,
  prepareDraftLayers,
  readPendingFile,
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
      await dropPendingChange({ paths, scope: "workspace", path: "old.html", timeoutMs: 1000 }),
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
    const { paths } = await layers();
    await expect(
      dropPendingChange({ paths, scope: "workspace", path: "../.bashrc", timeoutMs: 1000 }),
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
