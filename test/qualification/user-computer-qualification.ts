import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chown, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone, type HostDirectoryGrant } from "@himawari-agent/application";
import {
  COMPUTER_WORKSPACE,
  computerDiskPaths,
  computerDraftKey,
  computerKey,
  computerNames,
  computerOwnerKey,
  parseUserComputerConfig,
  serveUserComputers,
  UNSAVED_COPIES_DIRECTORY,
  UserComputerClient,
  UserComputerError,
  UserComputerManager,
} from "@himawari-agent/runtime-sandbox";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { COMPUTER_COMMAND_CANDIDATES } from "../../apps/agent-service/src/computer-commands.ts";
import {
  BROWSER_CAPABILITY_REF,
  BrowserToolError,
  ProductionBrowserTools,
} from "../../apps/agent-service/src/production-browser-tools.ts";
import {
  chatFileInlineTokens,
  renderChatFileCard,
} from "../../apps/agent-service/src/production-chat-files.ts";
import {
  type ComputerToolName,
  computerFilePlace,
  createProductionComputerTools,
  type PicturePart,
  type ProductionComputerTools,
} from "../../apps/agent-service/src/production-computer-tools.ts";
import { NO_PAYMENT_HOOKS, NO_PURCHASES } from "../fixtures/no-purchases.js";

const enabled = process.env["HIMAWARI_COMPUTER_QUALIFICATION"] === "1";
const computerDescribe = enabled ? describe : describe.skip;
const runtime = process.env["HIMAWARI_COMPUTER_RUNTIME"] ?? "runc";
const dockerExecutable = process.env["HIMAWARI_CONTAINER_DOCKER_CLI"] ?? "/usr/bin/docker";
const IMAGE = {
  reference: "docker.io/library/alpine",
  digest: "sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc",
};
const DISK_BYTES = 64 * 1024 * 1024;
const RUNTIME_ROOT = path.resolve("dist/node-runtime");

function configuration(stateDirectory: string, socketPath: string, hostRoot: string) {
  return {
    schemaVersion: "user-computers.v1",
    docker: { executable: dockerExecutable, host: "unix:///var/run/docker.sock" },
    runtime,
    image: IMAGE,
    stateDirectory,
    socket: { path: socketPath, groupId: null },
    disk: { mode: "loop", sizeBytes: DISK_BYTES, draftSizeBytes: DISK_BYTES },
    resources: { memoryBytes: 256 * 1024 * 1024, cpus: 0.5, maxProcesses: 128 },
    admission: { startBytes: 64 * 1024 * 1024, reserveBytes: 0, waitMs: 1500, pollMs: 250 },
    idle: {
      stopAfterMs: 15 * 60 * 1000,
      browserStopAfterMs: 3 * 24 * 60 * 60 * 1000,
      checkIntervalMs: 60_000,
      staleAfterMs: 30 * 86_400_000,
      draftAbandonAfterMs: 86_400_000,
    },
    commandTimeoutMs: 60_000,
    stopGraceSeconds: 1,
    beforeStop: { argv: ["sh", "-c", "date > /home/himawari/.stopped-cleanly"], timeoutSeconds: 5 },
    hostPaths: {
      runtimeRoots: [path.join(hostRoot, "runtimes")],
      seedRoots: [path.join(hostRoot, "seeds")],
    },
  };
}

function config(stateDirectory: string, socketPath: string, hostRoot: string) {
  return parseUserComputerConfig(configuration(stateDirectory, socketPath, hostRoot));
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

computerDescribe("每人一台电脑（真实 Docker）", () => {
  const run = Math.random().toString(16).slice(2, 10);
  const userA = `qualification-a-${run}`;
  const userB = `qualification-b-${run}`;
  let root = "";
  let clock = Date.now();
  let roomForOne = false;
  const deadline = () => new Date(clock + 60_000).toISOString();
  let manager: UserComputerManager;
  let client: UserComputerClient;
  let closeServer = async () => {};

  const shell = (ownerId: string, script: string, allowedDomains: readonly string[] = []) =>
    client.exec({
      ownerId,
      argv: ["sh", "-c", script],
      allowedDomains,
      deadlineAt: deadline(),
      maxOutputBytes: 64 * 1024,
    });

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "himawari-computer-"));
    const socketPath = path.join(root, "computers.sock");
    for (const directory of ["runtimes/v1", "runtimes/v2", "seeds/project", "elsewhere"])
      await mkdir(path.join(root, directory), { recursive: true });
    manager = new UserComputerManager(config(path.join(root, "state"), socketPath, root), {
      now: () => clock,
      availableMemoryBytes: async () => {
        if (!roomForOne) return Number.MAX_SAFE_INTEGER;
        const running = (await manager.status()).filter((item) => item.state === "running");
        return running.length === 0 ? Number.MAX_SAFE_INTEGER : 0;
      },
    });
    const server = await serveUserComputers(manager, socketPath);
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
    client = new UserComputerClient(socketPath);
  }, 120_000);

  afterAll(async () => {
    for (const owner of [userA, userB]) await manager.deleteComputer(owner).catch(() => undefined);
    await closeServer();
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }, 120_000);

  it("第一次用时开机，在电脑里执行并读写家目录", async () => {
    const result = await shell(
      userA,
      'echo "$HOME"; mkdir -p .local/lib; echo kept > .local/lib/marker; cat .local/lib/marker',
    );
    expect(result.exitCode).toBe(0);
    expect(decode(result.stdout)).toBe("/home/himawari\nkept\n");
    const [status] = (await manager.status()).filter(
      (item) => item.ownerKey === computerOwnerKey(userA),
    );
    expect(status?.state).toBe("running");
  }, 300_000);

  it("电脑跑满时给旁边的服务让路：内核里它的处理器份额比没设过的容器低", async () => {
    const { execFileSync } = await import("node:child_process");
    const docker = (args: string[]) =>
      execFileSync(dockerExecutable, args, { encoding: "utf8" }).trim();
    const share = async (name: string) => {
      const id = docker(["container", "inspect", "--format", "{{.Id}}", name]);
      const places = [
        `/sys/fs/cgroup/system.slice/docker-${id}.scope/cpu.weight`,
        `/sys/fs/cgroup/docker/${id}/cpu.weight`,
        `/sys/fs/cgroup/cpu/docker/${id}/cpu.shares`,
      ];
      for (const place of places) {
        const value = await readFile(place, "utf8").catch(() => null);
        if (value !== null) return Number(value);
      }
      throw new Error(`no processor share for ${name}`);
    };
    await shell(userA, "true");
    const ordinary = `qualification-ordinary-${run}`;
    docker([
      ...["run", "--detach", "--name", ordinary],
      ...[`${IMAGE.reference}@${IMAGE.digest}`, "sleep", "60"],
    ]);
    try {
      const computer = computerNames(computerOwnerKey(userA)).container;
      expect(await share(computer)).toBeLessThan(await share(ordinary));
    } finally {
      docker(["container", "rm", "--force", ordinary]);
    }
  }, 120_000);

  it("标准输入、退出码和输出上限都如实交回", async () => {
    const echoed = await client.exec({
      ownerId: userA,
      argv: ["cat"],
      stdin: new TextEncoder().encode("from stdin"),
      allowedDomains: [],
      deadlineAt: deadline(),
      maxOutputBytes: 4,
    });
    expect(decode(echoed.stdout)).toBe("from");
    expect(echoed.truncated).toBe(true);
    const failed = await shell(userA, "echo oops >&2; exit 7");
    expect(failed.exitCode).toBe(7);
    expect(decode(failed.stderr)).toBe("oops\n");
  }, 120_000);

  it("点停：正在跑的命令和它放到后台的进程马上停掉，不等到期；反向：没点停的命令照常跑完", async () => {
    const left = async () =>
      decode(
        (await shell(userA, "pgrep -f 'sleep 30[1]' >/dev/null && echo up || echo none")).stdout,
      );
    const controller = new AbortController();
    const startedAt = Date.now();
    const running = client.exec({
      ownerId: userA,
      argv: ["sh", "-c", "sleep 301 & sleep 301"],
      allowedDomains: [],
      deadlineAt: deadline(),
      maxOutputBytes: 1024,
      signal: controller.signal,
    });
    const settled = running.then(
      () => null,
      (error: unknown) => error,
    );
    while ((await left()) !== "up\n") await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    const error = await settled;
    expect(error).toBeInstanceOf(UserComputerError);
    expect((error as UserComputerError).code).toBe("COMPUTER_CANCELLED");
    let remaining = await left();
    for (let tries = 0; remaining !== "none\n" && tries < 25; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      remaining = await left();
    }
    expect(remaining).toBe("none\n");
    expect(Date.now() - startedAt).toBeLessThan(30_000);
    const untouched = new AbortController();
    const finished = await client.exec({
      ownerId: userA,
      argv: ["sh", "-c", "sleep 1; echo done"],
      allowedDomains: [],
      deadlineAt: deadline(),
      maxOutputBytes: 1024,
      signal: untouched.signal,
    });
    expect(decode(finished.stdout)).toBe("done\n");
  }, 120_000);

  it("空闲够久就关机，再用时开机，家目录里的东西还在", async () => {
    clock += 60 * 1000;
    expect(await manager.stopIdle()).toEqual([]);
    clock += 15 * 60 * 1000;
    expect(await manager.stopIdle()).toEqual([computerOwnerKey(userA)]);
    const [stopped] = (await manager.status()).filter(
      (item) => item.ownerKey === computerOwnerKey(userA),
    );
    expect(stopped?.state).toBe("stopped");
    const result = await shell(
      userA,
      "cat .local/lib/marker; test -s .stopped-cleanly && echo hook-ran",
    );
    expect(decode(result.stdout)).toBe("kept\nhook-ran\n");
  }, 300_000);

  it("反向：用户 B 看不到 A 的文件，也连不到 A 的电脑", async () => {
    const own = await shell(userB, "ls -A /home/himawari | grep -v lost+found; echo done");
    expect(decode(own.stdout)).toBe("done\n");
    const { execFileSync } = await import("node:child_process");
    const docker = (args: string[]) =>
      execFileSync(dockerExecutable, args, { encoding: "utf8" }).trim();
    const namesA = computerNames(computerOwnerKey(userA));
    await shell(userA, "(nc -lk -p 8080 -e echo from-a >/dev/null 2>&1 &)");
    const local = await shell(userA, "nc -w 3 127.0.0.1 8080 </dev/null");
    expect(decode(local.stdout)).toBe("from-a\n");
    const addressA = docker([
      "container",
      "inspect",
      "--format",
      "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
      namesA.container,
    ]);
    expect(addressA).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    const sameNetwork = docker([
      "run",
      "--rm",
      "--network",
      namesA.network,
      `${IMAGE.reference}@${IMAGE.digest}`,
      "sh",
      "-c",
      `nc -w 3 ${addressA} 8080 </dev/null || echo blocked`,
    ]);
    expect(sameNetwork).toBe("from-a");
    const fromB = await shell(
      userB,
      `nc -w 3 ${addressA} 8080 </dev/null 2>/dev/null || echo blocked`,
    );
    expect(decode(fromB.stdout)).toBe("blocked\n");
  }, 300_000);

  it("只放行这次调用给的网址，别的网址代理拒绝", async () => {
    const denied = await shell(
      userA,
      'wget -q -O /dev/null -T 10 http://example.com/ 2>&1; echo "exit=$?"',
    );
    expect(decode(denied.stdout)).toMatch(/403|exit=1/);
    const allowed = await shell(
      userA,
      'wget -q -O - -T 20 http://example.com/ | grep -o "Example Domain" | head -1',
      ["example.com"],
    );
    expect(decode(allowed.stdout)).toBe("Example Domain\n");
  }, 120_000);

  it("磁盘写满就写不进", async () => {
    const result = await shell(
      userB,
      'dd if=/dev/zero of=/home/himawari/fill bs=1M count=200 2>/dev/null; echo "exit=$?"; rm -f /home/himawari/fill',
    );
    expect(decode(result.stdout)).toBe("exit=1\n");
  }, 120_000);

  it("第一次用时把原工作目录复制进电脑，只复制一次；授权根以外的目录不复制", async () => {
    const source = path.join(root, "seeds", "project");
    await mkdir(path.join(source, "notes"), { recursive: true });
    await writeFile(path.join(source, "notes", "hello.txt"), "original\n");
    const first = await client.seedWorkspace({ ownerId: userA, source });
    expect(first).toMatchObject({ copied: true });
    expect(first.seededAt).not.toBeNull();
    await writeFile(path.join(source, "notes", "hello.txt"), "changed on host\n");
    const second = await client.seedWorkspace({ ownerId: userA, source });
    expect(second).toMatchObject({ copied: false, seededAt: first.seededAt });
    const inside = await shell(userA, "cat /home/himawari/workspace/notes/hello.txt");
    expect(decode(inside.stdout)).toBe("original\n");
    const outside = await client
      .seedWorkspace({ ownerId: userB, source: path.join(root, "elsewhere") })
      .catch((error: unknown) => error);
    expect((outside as UserComputerError).code).toBe("COMPUTER_REQUEST_INVALID");
    const escaped = await client
      .seedWorkspace({ ownerId: userB, source: path.join(root, "seeds", "..", "elsewhere") })
      .catch((error: unknown) => error);
    expect((escaped as UserComputerError).code).toBe("COMPUTER_REQUEST_INVALID");
    const empty = await shell(userB, "test -e /home/himawari/workspace && echo found || echo none");
    expect(decode(empty.stdout)).toBe("none\n");
  }, 300_000);

  it("程序目录只读挂进电脑，换版本时重建电脑但家目录还在", async () => {
    await writeFile(path.join(root, "runtimes", "v1", "marker"), "v1\n");
    await writeFile(path.join(root, "runtimes", "v2", "marker"), "v2\n");
    const withRuntime = (version: string, script: string) =>
      client.exec({
        ownerId: userA,
        argv: ["sh", "-c", script],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 4096,
        runtime: path.join(root, "runtimes", version),
      });
    const first = await withRuntime(
      "v1",
      "cat /opt/himawari/marker; touch /opt/himawari/written 2>/dev/null || echo read-only",
    );
    expect(decode(first.stdout)).toBe("v1\nread-only\n");
    const unchanged = await shell(userA, "cat /opt/himawari/marker");
    expect(decode(unchanged.stdout)).toBe("v1\n");
    const second = await withRuntime(
      "v2",
      "cat /opt/himawari/marker; cat /home/himawari/workspace/notes/hello.txt",
    );
    expect(decode(second.stdout)).toBe("v2\noriginal\n");
    const rejected = await client
      .exec({
        ownerId: userA,
        argv: ["true"],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 64,
        runtime: path.join(root, "elsewhere"),
      })
      .catch((error: unknown) => error);
    expect((rejected as UserComputerError).code).toBe("COMPUTER_REQUEST_INVALID");
  }, 300_000);

  it("挂进电脑的程序目录被删掉后，不带程序目录的调用重建电脑，家目录还在", async () => {
    await mkdir(path.join(root, "runtimes", "v3"), { recursive: true });
    await writeFile(path.join(root, "runtimes", "v3", "marker"), "v3\n");
    const mounted = await client.exec({
      ownerId: userA,
      argv: ["cat", "/opt/himawari/marker"],
      allowedDomains: [],
      deadlineAt: deadline(),
      maxOutputBytes: 64,
      runtime: path.join(root, "runtimes", "v3"),
    });
    expect(decode(mounted.stdout)).toBe("v3\n");
    clock += 20 * 60 * 1000;
    await manager.stopIdle();
    await rm(path.join(root, "runtimes", "v3"), { recursive: true, force: true });
    const after = await shell(
      userA,
      "test -e /opt/himawari/marker && echo stale || echo none; cat /home/himawari/workspace/notes/hello.txt",
    );
    expect(after.exitCode).toBe(0);
    expect(decode(after.stdout)).toBe("none\noriginal\n");
  }, 300_000);

  it("每一轮在自己的草稿层上改：收进之前别的轮看不到，收进后真文件一致；删除和冲突照实报告；轮结束草稿电脑删掉", async () => {
    const report = {
      scope: "workspace",
      skipNames: ["node_modules"],
      limit: 200,
      hashLimitBytes: 32 * 1024 * 1024,
    };
    const inDraft = (draft: string, script: string) =>
      client.exec({
        ownerId: userA,
        argv: ["sh", "-c", script],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 64 * 1024,
        draft,
      });
    const settle = (draft: string, settleId: string) =>
      client.settleDraft({ ownerId: userA, draft, settleId, report });
    const close = (draft: string) =>
      client.closeDraft({ ownerId: userA, draft, settleId: "run-end", report });
    const { execFileSync } = await import("node:child_process");
    const draftContainer = (draft: string) =>
      execFileSync(
        dockerExecutable,
        [
          "container",
          "ls",
          "--all",
          "--quiet",
          "--filter",
          `name=${computerNames(computerDraftKey(userA, draft)).container}`,
        ],
        { encoding: "utf8" },
      ).trim();

    const written = await inDraft(
      "run-1",
      "cd workspace && echo draft > notes/draft.txt && echo changed > notes/hello.txt && mkdir -p node_modules && echo x > node_modules/x.js",
    );
    expect(written.exitCode).toBe(0);
    expect(decode((await shell(userA, "cat workspace/notes/hello.txt")).stdout)).toBe("original\n");
    const settled = await settle("run-1", "call-1");
    expect(settled.truncated).toBe(false);
    expect(
      settled.changes.map(({ path, kind, conflict }) => [path, kind, conflict]).sort(),
    ).toEqual([
      ["notes/draft.txt", "created", false],
      ["notes/hello.txt", "modified", false],
    ]);
    expect(await settle("run-1", "call-1")).toEqual(settled);
    expect(
      decode(
        (
          await shell(
            userA,
            "cat workspace/notes/draft.txt workspace/notes/hello.txt workspace/node_modules/x.js",
          )
        ).stdout,
      ),
    ).toBe("draft\nchanged\nx\n");

    const removed = await inDraft("run-2", "rm workspace/notes/draft.txt");
    expect(removed.exitCode).toBe(0);
    expect((await settle("run-2", "call-2")).changes).toMatchObject([
      { path: "notes/draft.txt", kind: "deleted", sha256After: null },
    ]);
    expect((await shell(userA, "test -e workspace/notes/draft.txt")).exitCode).toBe(1);

    await inDraft("run-3", "echo from-3 > workspace/notes/hello.txt");
    await inDraft("run-4", "echo from-4 > workspace/notes/hello.txt");
    expect((await settle("run-3", "call-3")).changes).toMatchObject([
      { path: "notes/hello.txt", kind: "modified", conflict: false },
    ]);
    expect((await settle("run-4", "call-4")).changes).toMatchObject([
      { path: "notes/hello.txt", kind: "modified", conflict: true },
    ]);
    expect(decode((await shell(userA, "cat workspace/notes/hello.txt")).stdout)).toBe("from-3\n");

    const read = async (draft: string, file: string, draftHeard: readonly string[] = []) =>
      decode(
        (
          await client.exec({
            ownerId: userA,
            argv: ["cat", file],
            allowedDomains: [],
            deadlineAt: deadline(),
            maxOutputBytes: 64 * 1024,
            draft,
            draftHeard,
          })
        ).stdout,
      );
    const hello = "workspace/notes/hello.txt";
    const unsavedHello = `${UNSAVED_COPIES_DIRECTORY}/${hello}`;
    expect(await read("run-4", hello)).toBe("from-3\n");
    expect(await read("run-4", unsavedHello)).toBe("from-4\n");
    expect(await read("run-3", hello)).toBe("from-3\n");
    const newsFor = (draft: string) =>
      client.readDraftNews({
        ownerId: userA,
        draft,
        report: { scope: report.scope, skipNames: report.skipNames, limit: 20 },
        heard: [],
      });
    const heardByFour = (await newsFor("run-4")).latest.map(({ id }) => id);
    expect(await read("run-4", hello, heardByFour)).toBe("from-3\n");
    await inDraft("run-4", `echo from-4 >> ${hello}`);
    expect((await settle("run-4", "call-5")).changes).toMatchObject([
      { path: "notes/hello.txt", conflict: false },
    ]);
    expect(await read("run-3", hello)).toBe("from-3\nfrom-4\n");
    expect((await newsFor("run-3")).latest.map((item) => item.path)).toEqual(["notes/hello.txt"]);
    await inDraft("run-3", `echo blind > ${hello}`);
    expect((await settle("run-3", "call-6")).changes).toMatchObject([
      { path: "notes/hello.txt", conflict: true },
    ]);
    expect(await read("run-3", hello)).toBe("from-3\nfrom-4\n");
    expect(decode((await shell(userA, `cat ${hello}`)).stdout)).toBe("from-3\nfrom-4\n");

    for (const draft of ["run-1", "run-2", "run-3", "run-4"]) {
      expect(draftContainer(draft)).not.toBe("");
      await close(draft);
      expect(draftContainer(draft)).toBe("");
    }
    expect(await settle("run-1", "call-late")).toEqual({
      changes: [],
      truncated: false,
      pendingUntil: null,
    });

    await inDraft("run-5", "rm workspace/notes/hello.txt");
    const held = await client.closeDraft({
      ownerId: userA,
      draft: "run-5",
      settleId: "run-end",
      report,
      hold: { modify: [], remove: ["notes/hello.txt"] },
    });
    expect(held.changes).toMatchObject([
      { path: "notes/hello.txt", kind: "deleted", pending: true },
    ]);
    expect(held.pendingUntil).not.toBeNull();
    expect(draftContainer("run-5")).toBe("");
    expect(decode((await shell(userA, "cat workspace/notes/hello.txt")).stdout)).toBe(
      "from-3\nfrom-4\n",
    );
    const where = { ownerId: userA, draft: "run-5", scope: "workspace", path: "notes/hello.txt" };
    await shell(userA, "echo from-6 > workspace/notes/hello.txt");
    expect(
      await client.applyDraftChange({ ...where, hashLimitBytes: report.hashLimitBytes }),
    ).toMatchObject({ outcome: "changed" });
    expect(decode((await shell(userA, "cat workspace/notes/hello.txt")).stdout)).toBe("from-6\n");
    expect(
      await client.applyDraftChange({ ...where, hashLimitBytes: report.hashLimitBytes }),
    ).toMatchObject({ outcome: "applied" });
    expect((await shell(userA, "test -e workspace/notes/hello.txt")).exitCode).toBe(1);
    expect(
      await client.applyDraftChange({ ...where, hashLimitBytes: report.hashLimitBytes }),
    ).toMatchObject({ outcome: "gone" });
    await shell(userA, "echo original > workspace/notes/hello.txt");
  }, 300_000);

  it("[ADR-0369] 试跑的草稿只能看和读、不收回工作目录：真文件一个字都不变，丢掉后草稿电脑和改动都没了；反向：普通草稿照常收回，也不能当试跑来看", async () => {
    const report = {
      scope: "workspace",
      skipNames: ["node_modules"],
      limit: 200,
      hashLimitBytes: 32 * 1024 * 1024,
    };
    const trial = { ownerId: userA, draft: "trial:thread:trial:one" };
    const inDraft = (draft: string, script: string) =>
      client.exec({
        ownerId: userA,
        argv: ["sh", "-c", script],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 64 * 1024,
        draft,
      });
    const real = async () =>
      decode((await shell(userA, "cd workspace && ls -R notes && cat notes/*")).stdout);
    await shell(userA, "echo keep > workspace/notes/keep.txt");
    const untouched = await real();
    expect(
      (
        await inDraft(
          trial.draft,
          "cd workspace && echo tried > notes/tried.txt && echo changed > notes/hello.txt && rm notes/keep.txt && echo home > ~/outside.txt",
        )
      ).exitCode,
    ).toBe(0);
    expect(decode((await inDraft(trial.draft, "cat workspace/notes/tried.txt")).stdout)).toBe(
      "tried\n",
    );
    expect(await real()).toBe(untouched);
    const other = { ownerId: userA, draft: "run-beside-the-trial" };
    const beside = async (text: string) => {
      await inDraft(other.draft, `echo ${text} > workspace/notes/beside.txt`);
      await client.settleDraft({ ...other, settleId: text, report });
    };
    await beside("first");
    expect(decode((await inDraft(trial.draft, "cat workspace/notes/beside.txt")).stdout)).toBe(
      "first\n",
    );
    await beside("second");
    await client.closeDraft({ ...other, settleId: "run-end", report });
    const before = await real();
    expect(before).toContain("second");
    const seen = await client.inspectTrialDraft({ ...trial, report });
    expect(seen.truncated).toBe(false);
    expect(seen.changes.map(({ path, kind }) => [path, kind]).sort()).toEqual([
      ["notes/hello.txt", "modified"],
      ["notes/keep.txt", "deleted"],
      ["notes/tried.txt", "created"],
    ]);
    const read = (path: string) =>
      client.readTrialDraftFile({ ...trial, scope: "workspace", path, maxBytes: 1024 });
    expect(Buffer.from((await read("notes/tried.txt")).content ?? "", "base64").toString()).toBe(
      "tried\n",
    );
    expect((await read("notes/keep.txt")).content).toBeNull();
    await expect(
      client.settleDraft({ ...trial, settleId: "call-1", report }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
    await expect(
      client.closeDraft({ ...trial, settleId: "run-end", report }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
    await expect(
      client.inspectTrialDraft({ ownerId: userA, draft: "run-ordinary", report }),
    ).rejects.toMatchObject({ code: "COMPUTER_REQUEST_INVALID" });
    expect(await real()).toBe(before);
    expect((await shell(userA, "test -e ~/outside.txt")).exitCode).toBe(1);
    const { execFileSync } = await import("node:child_process");
    const container = () =>
      execFileSync(
        dockerExecutable,
        [
          "container",
          "ls",
          "--all",
          "--quiet",
          "--filter",
          `name=${computerNames(computerDraftKey(userA, trial.draft)).container}`,
        ],
        { encoding: "utf8" },
      ).trim();
    expect(container()).toBe("");
    expect(decode((await inDraft(trial.draft, "cat workspace/notes/tried.txt")).stdout)).toBe(
      "tried\n",
    );
    expect(container()).not.toBe("");
    expect(await client.dropTrialDraft(trial)).toEqual({ dropped: true });
    expect(container()).toBe("");
    expect(await client.dropTrialDraft(trial)).toEqual({ dropped: false });
    expect(await client.inspectTrialDraft({ ...trial, report })).toEqual({
      changes: [],
      truncated: false,
    });
    expect(await real()).toBe(before);
    await shell(userA, "rm workspace/notes/keep.txt workspace/notes/beside.txt");
  }, 300_000);

  it("内存不够时先关最久没用的空闲电脑，还不够就报在等什么", async () => {
    clock += 20 * 60 * 1000;
    await manager.stopIdle();
    await shell(userA, "true");
    clock += 60 * 1000;
    roomForOne = true;
    await expect(shell(userB, "true")).resolves.toMatchObject({ exitCode: 0 });
    const states = await manager.status();
    expect(states.find((item) => item.ownerKey === computerOwnerKey(userA))?.state).toBe("stopped");
    const busy = shell(userB, "sleep 4");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const waited = await shell(userA, "true").catch((error: unknown) => error);
    await busy;
    expect(waited).toBeInstanceOf(UserComputerError);
    expect((waited as UserComputerError).code).toBe("COMPUTER_WAITING_FOR_MEMORY");
    expect((waited as UserComputerError).detail).toContain("等内存");
    roomForOne = false;
  }, 300_000);

  it("浏览器在另一台电脑里：旧的浏览器登录状态搬过去一次，跑命令的电脑里读不到、连不到；反向：浏览器电脑只肯跑浏览器", async () => {
    const mark = `cookie-${run}`;
    const seeded = await shell(
      userA,
      `mkdir -p ~/.himawari/browser/profile/Default && printf %s ${mark} > ~/.himawari/browser/profile/Default/Cookies && : > ~/.himawari/browser/daemon.pid`,
    );
    expect(seeded.exitCode).toBe(0);
    const browserCall = await client.exec({
      ownerId: userA,
      argv: ["himawari-browser"],
      allowedDomains: [],
      deadlineAt: deadline(),
      maxOutputBytes: 1024,
      computer: "browser",
    });
    expect(browserCall.exitCode).not.toBe(0);
    const browserHome = computerDiskPaths(
      path.join(root, "state"),
      computerKey(userA, "browser"),
    ).home;
    expect(
      await readFile(path.join(browserHome, ".himawari/browser/profile/Default/Cookies"), "utf8"),
    ).toBe(mark);
    await expect(
      readFile(path.join(browserHome, ".himawari/browser/daemon.pid"), "utf8"),
    ).rejects.toThrow();
    const apart = await shell(
      userA,
      `test ! -e ~/.himawari/browser && ! grep -rqsF ${mark} /home /tmp /root /mnt /opt; echo $?`,
    );
    expect(decode(apart.stdout)).toBe("0\n");
    const { execFileSync } = await import("node:child_process");
    const docker = (args: string[]) =>
      execFileSync(dockerExecutable, args, { encoding: "utf8" }).trim();
    const mainNames = computerNames(computerKey(userA));
    const browserNames = computerNames(computerKey(userA, "browser"));
    expect(browserNames.container).not.toBe(mainNames.container);
    expect(
      docker([
        "container",
        "inspect",
        "--format",
        "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}",
        browserNames.container,
      ]),
    ).toBe(browserNames.network);
    expect(
      docker([
        "container",
        "inspect",
        "--format",
        "{{range .Mounts}}{{.Source}} {{end}}",
        mainNames.container,
      ]),
    ).not.toContain(browserHome);
    const shellInBrowser = await client
      .exec({
        ownerId: userA,
        argv: ["sh", "-c", "cat ~/.himawari/browser/profile/Default/Cookies"],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 1024,
        computer: "browser",
      })
      .catch((error: unknown) => error);
    expect((shellInBrowser as UserComputerError).code).toBe("COMPUTER_REQUEST_INVALID");
    await manager.deleteComputer(userA);
    expect(
      docker(["container", "ls", "--all", "--quiet", "--filter", `name=${browserNames.container}`]),
    ).toBe("");
  }, 300_000);

  it("反向：浏览器电脑没开着时要看实时画面，直接说没有页面，不去开机", async () => {
    const channel = client.live({
      ownerId: userB,
      session: "0".repeat(32),
      maxWidth: 640,
      maxHeight: 480,
      quality: 50,
      controlLimitMs: 600_000,
      controlWarnMs: 0,
      maxFileBytes: 1_000_000,
    });
    const messages: Record<string, unknown>[] = [];
    channel.onMessage((message) => messages.push({ ...message }));
    await new Promise<void>((resolve) => channel.onClose(resolve));
    expect(messages).toEqual([{ type: "end", reason: "BROWSER_NO_PAGE" }]);
    expect(
      (await manager.status()).some((item) => item.ownerKey === computerKey(userB, "browser")),
    ).toBe(false);
  }, 300_000);
});

computerDescribe(
  "上线换掉电脑服务和主程序时，正在跑的命令接着跑（真实 Docker，电脑服务是独立进程）",
  () => {
    const owner = `kept-${Math.random().toString(16).slice(2, 10)}`;
    const command = { ownerId: owner, draft: "run-kept" };
    const deadline = () => new Date(Date.now() + 120_000).toISOString();
    let root = "";
    let socketPath = "";
    let host: ChildProcess | undefined;

    const startHost = async () => {
      const child = spawn(
        process.execPath,
        [
          path.resolve("packages/runtime-sandbox/src/user-computer/host-main.ts"),
          "--config",
          path.join(root, "computers.json"),
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      await new Promise<void>((resolve, reject) => {
        child.once("exit", (code) => reject(new Error(`COMPUTER_HOST_EXITED:${code}`)));
        child.stdout.on("data", (chunk: Buffer) => {
          if (chunk.toString().includes("USER_COMPUTER_HOST_READY")) resolve();
        });
      });
      host = child;
    };
    const endHost = async (signal: NodeJS.Signals) => {
      const child = host;
      host = undefined;
      if (!child || child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill(signal);
      await exited;
    };
    const keep = (id: string, script: string, signal?: AbortSignal) =>
      new UserComputerClient(socketPath).exec({
        ...command,
        keep: id,
        argv: ["sh", "-c", script],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 64 * 1024,
        ...(signal ? { signal } : {}),
      });
    const attach = (id: string) =>
      new UserComputerClient(socketPath).attach({
        ...command,
        keep: id,
        deadlineAt: deadline(),
        maxOutputBytes: 64 * 1024,
      });
    const look = async (script: string) =>
      decode(
        (
          await new UserComputerClient(socketPath).exec({
            ...command,
            argv: ["sh", "-c", script],
            allowedDomains: [],
            deadlineAt: deadline(),
            maxOutputBytes: 4096,
          })
        ).stdout,
      );
    const until = async (script: string, expected: string) => {
      for (let tries = 0; tries < 100; tries++) {
        if ((await look(script)) === expected) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(`NEVER:${script}`);
    };

    beforeAll(async () => {
      root = await mkdtemp(path.join(tmpdir(), "himawari-computer-kept-"));
      socketPath = path.join(root, "socket", "computers.sock");
      for (const directory of ["runtimes", "seeds"])
        await mkdir(path.join(root, directory), { recursive: true });
      await writeFile(
        path.join(root, "computers.json"),
        JSON.stringify(configuration(path.join(root, "state"), socketPath, root)),
        { mode: 0o600 },
      );
      await startHost();
    }, 120_000);

    afterAll(async () => {
      await endHost("SIGTERM");
      const manager = new UserComputerManager(config(path.join(root, "state"), socketPath, root));
      await manager.deleteComputer(owner).catch(() => undefined);
      await manager.close();
      await rm(root, { recursive: true, force: true });
    }, 120_000);

    it.each(["SIGTERM", "SIGKILL"] as const)(
      "电脑服务被 %s 停掉又起来：同一条命令没停也没重跑，原来等着的连接自己接上，拿到完整输出",
      async (signal) => {
        const id = `call-${signal}`;
        const running = keep(
          id,
          `echo start >> ~/${id}; echo first; sleep 12; echo last; echo problem >&2; exit 3`,
        );
        await until(`cat ~/${id} 2>/dev/null`, "start\n");
        await endHost(signal);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await startHost();
        const finished = await running;
        expect(decode(finished.stdout)).toBe("first\nlast\n");
        expect(decode(finished.stderr)).toBe("problem\n");
        expect(finished.exitCode).toBe(3);
        expect(await look(`cat ~/${id}`)).toBe("start\n");
      },
      300_000,
    );

    it("主程序换了新版本：另一个进程按编号接回，还在跑的等它做完，已经做完的直接拿结果", async () => {
      const gone = keep("call-handover", "echo before; sleep 6; echo after").catch(() => undefined);
      await until("pgrep -f 'sleep [6]' >/dev/null && echo up || echo none", "up\n");
      const [first, second] = await Promise.all([attach("call-handover"), attach("call-handover")]);
      expect(decode(first.stdout)).toBe("before\nafter\n");
      expect(decode(second.stdout)).toBe("before\nafter\n");
      await gone;
      await endHost("SIGKILL");
      await startHost();
      expect(decode((await attach("call-handover")).stdout)).toBe("before\nafter\n");
    }, 300_000);

    it("反向：叫停后真的停掉，服务重启后也不会再活过来；没有过的编号说不认识", async () => {
      const controller = new AbortController();
      const settled = keep(
        "call-stop",
        "sleep 301 & sleep 301; echo survived >> ~/stopped",
        controller.signal,
      ).then(
        () => null,
        (error: unknown) => error,
      );
      await until("pgrep -f 'sleep 30[1]' >/dev/null && echo up || echo none", "up\n");
      controller.abort();
      expect(((await settled) as UserComputerError).code).toBe("COMPUTER_CANCELLED");
      await until("pgrep -f 'sleep 30[1]' >/dev/null && echo up || echo none", "none\n");
      await endHost("SIGKILL");
      await startHost();
      expect(await look("test -e ~/stopped && echo survived || echo none")).toBe("none\n");
      const unknown = await attach("call-never").catch((error: unknown) => error);
      expect((unknown as UserComputerError).code).toBe("COMPUTER_COMMAND_UNKNOWN");
    }, 300_000);

    it("反向：没人接手的一轮，它的命令一起停；别的轮的命令照跑", async () => {
      const client = new UserComputerClient(socketPath);
      const others = client.exec({
        ...command,
        draft: "run-other",
        keep: "call-other",
        argv: ["sh", "-c", "sleep 8; echo other finished"],
        allowedDomains: [],
        deadlineAt: deadline(),
        maxOutputBytes: 4096,
      });
      const left = ["call-left-1", "call-left-2"].map((id) =>
        keep(id, "echo start >> ~/left-started; sleep 302; echo survived >> ~/left").catch(
          (error: UserComputerError) => error,
        ),
      );
      await until("cat ~/left-started 2>/dev/null", "start\nstart\n");
      await client.stopCommand(command);
      for (const error of await Promise.all(left))
        expect((error as UserComputerError).code).toBe("COMPUTER_CANCELLED");
      await until("pgrep -f 'sleep 30[2]' >/dev/null && echo up || echo none", "none\n");
      expect(await look("test -e ~/left && echo survived || echo none")).toBe("none\n");
      expect(decode((await others).stdout)).toBe("other finished\n");
    }, 300_000);
  },
);

const toolsImage = process.env["HIMAWARI_COMPUTER_TOOLS_IMAGE"] ?? "";
const toolsDescribe = enabled && toolsImage ? describe : describe.skip;

toolsDescribe("七个编码工具在主人自己的电脑里跑（真实镜像和 Pi 运行器）", () => {
  const run = Math.random().toString(16).slice(2, 10);
  const owner = `tools-a-${run}`;
  const stranger = `tools-b-${run}`;
  const hostControlOwner = `tools-host-control-${run}`;
  let root = "";
  let socketPath = "";
  let manager: UserComputerManager;
  let closeServer = async () => {};
  let tools: ProductionComputerTools;
  let grantA: HostDirectoryGrant;
  let grantB: HostDirectoryGrant;

  const grantFor = (id: string, displayPath: string): HostDirectoryGrant => ({
    id,
    revision: 1,
    hostId: "qualification-host",
    canonicalRootId: `${id}-root`,
    displayPath,
    operations: ["read", "create", "update"],
    authorizationRef: `${id}-authorization`,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    revokedAt: null,
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
  });

  const call = (
    grant: HostDirectoryGrant,
    tool: ComputerToolName,
    parameters: Record<string, unknown>,
    ownerId = owner,
    runId = `run-${run}`,
  ) => {
    const toolCallId = `call-${Math.random().toString(16).slice(2)}`;
    return tools.execute({
      ownerId,
      runId,
      tool,
      toolCallId,
      hostId: grant.hostId,
      grant,
      parameters,
      ...(typeof parameters["path"] === "string"
        ? computerFilePlace(grant, parameters["path"])
        : { relativePath: null }),
      maximumOutputBytes: 256 * 1024,
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
    });
  };

  const text = (result: { readonly modelContent: string }) => {
    const parsed = JSON.parse(result.modelContent) as {
      readonly content: readonly { readonly text?: string }[];
    };
    return parsed.content.map((part) => part.text ?? "").join("\n");
  };

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "himawari-computer-tools-"));
    socketPath = path.join(root, "computers.sock");
    const projectA = path.join(root, "seeds", "project-a");
    const projectB = path.join(root, "seeds", "project-b");
    await mkdir(path.join(projectA, "docs"), { recursive: true });
    await mkdir(projectB, { recursive: true });
    await writeFile(path.join(projectA, "docs", "plan.md"), "# 计划\n向日葵 sunflower\n");
    await writeFile(path.join(projectB, "readme.txt"), "stranger\n");
    grantA = grantFor("grant-a", projectA);
    grantB = grantFor("grant-b", projectB);
    const configuration = parseUserComputerConfig({
      schemaVersion: "user-computers.v1",
      docker: { executable: dockerExecutable, host: "unix:///var/run/docker.sock" },
      runtime,
      image: { reference: null, digest: toolsImage },
      stateDirectory: path.join(root, "state"),
      socket: { path: socketPath, groupId: null },
      disk: { mode: "loop", sizeBytes: 512 * 1024 * 1024, draftSizeBytes: 512 * 1024 * 1024 },
      resources: { memoryBytes: 1024 * 1024 * 1024, cpus: 1, maxProcesses: 256 },
      admission: { startBytes: 64 * 1024 * 1024, reserveBytes: 0, waitMs: 1000, pollMs: 250 },
      idle: {
        stopAfterMs: 900_000,
        browserStopAfterMs: 900_000,
        checkIntervalMs: 60_000,
        staleAfterMs: 30 * 86_400_000,
        draftAbandonAfterMs: 86_400_000,
      },
      commandTimeoutMs: 120_000,
      stopGraceSeconds: 1,
      beforeStop: null,
      hostPaths: { runtimeRoots: [RUNTIME_ROOT], seedRoots: [path.join(root, "seeds")] },
    });
    manager = new UserComputerManager(configuration);
    const server = await serveUserComputers(manager, socketPath);
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
    tools = createProductionComputerTools({
      computers: new UserComputerClient(socketPath),
      runtimeRoot: () => RUNTIME_ROOT,
    });
  }, 120_000);

  afterAll(async () => {
    for (const ownerId of [owner, stranger, hostControlOwner, "deploy-check-a", "deploy-check-b"])
      await manager.deleteComputer(ownerId).catch(() => undefined);
    await closeServer();
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }, 120_000);

  it("第一次调用把原工作目录复制进电脑，读、列、找、搜都在电脑里完成", async () => {
    const read = await call(grantA, "read", { path: "docs/plan.md" });
    expect(read.isError).toBe(false);
    expect(text(read)).toContain("向日葵 sunflower");
    const listed = await call(grantA, "ls", { path: "." });
    expect(text(listed)).toContain("docs/");
    const found = await call(grantA, "find", { pattern: "*.md" });
    expect(text(found)).toContain("docs/plan.md");
    const searched = await call(grantA, "grep", { pattern: "sunflower" });
    expect(text(searched)).toContain("plan.md");
  }, 300_000);

  it("列给模型的命令和电脑里 bash 真能跑的一致；反向：编出来的命令不算有", async () => {
    if (!tools.commands) throw new Error("COMMANDS_MISSING");
    const invented = "himawari-no-such-command";
    const candidates = [...COMPUTER_COMMAND_CANDIDATES, invented];
    const commands = await tools.commands({
      ownerId: owner,
      candidates,
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
    });
    expect(commands.available).toEqual(expect.arrayContaining(["bash", "node", "python3", "awk"]));
    expect(commands.unavailable).toContain(invented);
    const shell = await call(grantA, "bash", {
      command: `for name in ${candidates.join(" ")}; do command -v "$name" >/dev/null || echo "missing:$name"; done`,
    });
    const missing = [...text(shell).matchAll(/missing:([\w-]+)/gu)].map((match) => match[1]);
    expect(missing).toEqual(commands.unavailable);
  }, 300_000);

  it("写和改落在电脑的家目录里，不碰原目录；bash 也在同一个工作目录", async () => {
    const written = await call(grantA, "write", { path: "notes/today.md", content: "第一行\n" });
    expect(written.isError).toBe(false);
    const edited = await call(grantA, "edit", {
      path: "notes/today.md",
      edits: [{ oldText: "第一行", newText: "改过的第一行" }],
    });
    expect(edited.isError).toBe(false);
    const shell = await call(grantA, "bash", {
      command: `pwd; cat notes/today.md; cat ${grantA.displayPath}/notes/today.md; python3 -c 'import sys; print(sys.version_info[0])'`,
    });
    expect(shell.isError).toBe(false);
    expect(text(shell)).toContain("/home/himawari/workspace\n改过的第一行\n改过的第一行\n3");
    await expect(
      readFile(path.join(grantA.displayPath, "notes", "today.md"), "utf8"),
    ).rejects.toThrow();
  }, 300_000);

  it("[I-COMPUTER-HOME] bash 里的 ~ 就是电脑的家目录：cd ~/workspace 进得去，临时文件仍放在 /tmp", async () => {
    const shell = await call(grantA, "bash", {
      command: 'cd ~/workspace && pwd && ls docs; echo "home=$HOME tmp=$TMPDIR"',
    });
    expect(text(shell)).toContain(
      "/home/himawari/workspace\nplan.md\nhome=/home/himawari tmp=/tmp",
    );
    expect(shell.isError).toBe(false);
  }, 300_000);

  it("在用户的电脑里用真浏览器查网页：手指第一下点了没声音的游戏拦下，鼠标点得响的照实说", async () => {
    const checker = await readFile(
      path.resolve("apps/agent-service/src/skills/web-pages/check_page.mjs"),
    );
    const game = Buffer.from(
      '<!DOCTYPE html><body><p id="needs-browser">open</p><script>document.querySelector("p").remove();let a;addEventListener("pointerdown",()=>{navigator.audioSession.type="playback";a??=new AudioContext();a.resume()})</script>',
    );
    const checked = await call(grantA, "bash", {
      command: [
        'at="$(mktemp -d)"',
        `printf %s ${checker.toString("base64")} | base64 -d > "$at/check_page.mjs"`,
        `printf %s ${game.toString("base64")} | base64 -d > "$at/game.html"`,
        '{ node "$at/check_page.mjs" "$at/game.html"; echo "exit=$?"; }',
      ].join(" && "),
    });
    expect(text(checked)).toContain('"sound":{"phone":"blocked","desktop":"on"}');
    expect(text(checked)).toContain("exit=1");
    const report = JSON.parse(text(checked).split("\n")[0] ?? "") as {
      readonly pictures: { readonly phone: string; readonly desktop: string };
    };
    for (const picture of Object.values(report.pictures)) {
      expect(picture).toMatch(/^\/tmp\/page-check-/u);
      const place = computerFilePlace(grantA, picture);
      const seen = await tools.lookAtPicture?.({
        ownerId: owner,
        runId: `run-${run}`,
        ...place,
        limits: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 },
        deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      });
      expect(seen).toMatchObject({ mediaType: expect.stringMatching(/^image\//u) });
      expect((await call(grantA, "read", { path: picture })).picture).toBe(true);
    }
    const folder = path.posix.dirname(report.pictures.phone);
    expect(text(await call(grantA, "ls", { path: folder }))).toContain("phone.png");
    const draft = `${folder}/draft.md`;
    expect((await call(grantA, "write", { path: draft, content: "first\n" })).isError).toBe(false);
    const edits = [{ oldText: "first", newText: "second" }];
    expect((await call(grantA, "edit", { path: draft, edits })).isError).toBe(false);
    expect(text(await call(grantA, "read", { path: draft }))).toContain("second");
  }, 300_000);

  it("[I-COMPUTER-HOME] 用 pip、npm 装的软件落在家目录，这一轮的电脑收掉、下一轮另开以后照样能用；放进 /tmp 的东西跟着这一轮没了", async () => {
    const installRun = `run-install-${run}`;
    const installed = await call(
      grantA,
      "bash",
      {
        command: [
          "set -e",
          "mkdir -p $TMPDIR/npm-sunflower",
          'echo \'{"name":"npm-sunflower","version":"1.0.0","bin":{"npm-sunflower":"cli.js"}}\' > $TMPDIR/npm-sunflower/package.json',
          "printf '#!/usr/bin/env node\\nconsole.log(\"npm ok\")\\n' > $TMPDIR/npm-sunflower/cli.js",
          "tarball=$(cd $TMPDIR/npm-sunflower && npm pack --silent)",
          "npm install -g --offline --no-audit --no-fund $TMPDIR/npm-sunflower/$tarball",
          "python3 - <<'PY'",
          "import os, zipfile",
          "name = os.environ['TMPDIR'] + '/pip_sunflower-1.0-py3-none-any.whl'",
          "info = 'pip_sunflower-1.0.dist-info/'",
          "with zipfile.ZipFile(name, 'w') as wheel:",
          "    wheel.writestr('pip_sunflower.py', 'def main(): print(\"pip ok\")\\n')",
          "    wheel.writestr(info + 'METADATA', 'Metadata-Version: 2.1\\nName: pip-sunflower\\nVersion: 1.0\\n')",
          "    wheel.writestr(info + 'WHEEL', 'Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')",
          "    wheel.writestr(info + 'entry_points.txt', '[console_scripts]\\npip-sunflower = pip_sunflower:main\\n')",
          "    wheel.writestr(info + 'RECORD', '')",
          "PY",
          "pip install --user --no-index $TMPDIR/pip_sunflower-1.0-py3-none-any.whl",
          "echo gone-with-this-run > $TMPDIR/left-in-tmp",
          "micromamba info | grep 'base environment'",
        ].join("\n"),
      },
      owner,
      installRun,
    );
    expect(installed.isError, text(installed)).toBe(false);
    expect(text(installed)).toContain("/home/himawari/.micromamba");
    await tools.files?.close({ ownerId: owner, runId: installRun });
    const later = await call(
      grantA,
      "bash",
      {
        command:
          "npm-sunflower; pip-sunflower; command -v npm-sunflower pip-sunflower; test -e $TMPDIR/left-in-tmp && echo tmp-kept || echo tmp-cleared",
      },
      owner,
      `run-after-install-${run}`,
    );
    expect(text(later)).toContain(
      "npm ok\npip ok\n/home/himawari/.local/bin/npm-sunflower\n/home/himawari/.local/bin/pip-sunflower\ntmp-cleared",
    );
  }, 300_000);

  it("[I-COMPUTER-HOME] 模型在电脑里开的本机服务，用 localhost 直接访问得到，不会被送去出网代理", async () => {
    const shell = await call(grantA, "bash", {
      command: [
        "python3 -m http.server 8931 --bind 127.0.0.1 --directory docs > /dev/null 2>&1 &",
        "server=$!",
        "for round in $(seq 30); do curl -s -m 2 --noproxy '*' -o /dev/null http://localhost:8931/ && break; sleep 0.2; done",
        "curl -s -m 5 http://localhost:8931/plan.md; curl -s -m 5 -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8931/plan.md",
        "kill $server",
      ].join("\n"),
    });
    expect(text(shell)).toContain("向日葵 sunflower\n200");
  }, 300_000);

  it("命令里用 pkill 按名字关掉自己开的程序，后面的步骤照常做完；连跑它的程序也一起关掉时，当场说中途被结束，不说不知道", async () => {
    const cleaned = await call(grantA, "bash", {
      command: [
        "python3 -m http.server 8932 --bind 127.0.0.1 > /dev/null 2>&1 &",
        "for round in $(seq 30); do curl -s -m 2 --noproxy '*' -o /dev/null http://localhost:8932/ && break; sleep 0.2; done",
        'echo "running=$(pgrep -fc "http.server 8932")"',
        'pkill -f "http.server 8932"',
        "sleep 1",
        'echo "left=$(pgrep -fc "http.server 8932")"',
      ].join("\n"),
    });
    expect(cleaned.isError, cleaned.modelContent).toBe(false);
    expect(text(cleaned)).toContain("running=1\nleft=0");
    const everything = await call(grantA, "bash", { command: "pkill -f container-pi-main" });
    expect(everything).toMatchObject({ isError: true, errorCode: "PI_RUNNER_ENDED" });
  }, 300_000);

  it("[I-COMPUTER-HOME] 用户叫停时，正在电脑里跑的 bash 命令跟着停，不留在后面继续写文件", async () => {
    const stop = new AbortController();
    const running = tools.execute({
      ownerId: owner,
      runId: `run-stop-${run}`,
      tool: "bash",
      toolCallId: `call-stop-${run}`,
      hostId: grantA.hostId,
      grant: grantA,
      parameters: { command: `while true; do date +%s%N > $TMPDIR/beat-${run}; sleep 0.2; done` },
      relativePath: null,
      maximumOutputBytes: 64 * 1024,
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      signal: stop.signal,
    });
    const beats = async () => {
      const seen = await new UserComputerClient(socketPath).exec({
        ownerId: owner,
        draft: `run-stop-${run}`,
        runtime: RUNTIME_ROOT,
        argv: ["sh", "-c", `cat /tmp/beat-${run} 2>/dev/null; true`],
        allowedDomains: [],
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        maxOutputBytes: 1024,
      });
      return decode(seen.stdout).trim();
    };
    await expect.poll(beats, { timeout: 60_000 }).not.toBe("");
    stop.abort();
    expect((await running).isError).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const stopped = await beats();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await beats()).toBe(stopped);
  }, 300_000);

  it("[I-HOST-CONTROL-SEED] 主机工作目录里有主机自己的恢复和回收目录（属主是主机服务账号）时，复制进电脑后先 bash 再 write 照样写得进", async () => {
    const project = path.join(root, "seeds", "project-host-control");
    await mkdir(path.join(project, "房源"), { recursive: true });
    await writeFile(path.join(project, "房源", "A01.md"), "中目黑 142,000 円\n");
    const hostServiceUid = 4242;
    for (const name of [".himawari-recovery", ".himawari-trash"]) {
      await mkdir(path.join(project, name), { mode: 0o700 });
      await writeFile(path.join(project, name, "host-only"), "host\n");
      await chown(path.join(project, name), hostServiceUid, hostServiceUid);
    }
    await chown(project, hostServiceUid, hostServiceUid);
    const grant = grantFor("grant-host-control", project);
    const ownerId = hostControlOwner;
    const listed = await call(grant, "bash", { command: "ls -la 房源/" }, ownerId);
    expect(listed.isError).toBe(false);
    const written = await call(grant, "write", { path: "候选.md", content: "# 候选\n" }, ownerId);
    expect(text(written)).not.toContain("HOST_RECOVERY_DIRECTORY_UNSAFE");
    expect(written.isError).toBe(false);
    const inside = await call(
      grant,
      "bash",
      {
        command:
          'cat 候选.md; test -e .himawari-trash/host-only && echo copied || echo not-copied; [ "$(stat -c %u 房源/A01.md)" = "$(id -u)" ] && echo owned || echo foreign',
      },
      ownerId,
    );
    expect(text(inside)).toContain("# 候选\nnot-copied\nowned");
  }, 300_000);

  it("[ADR-0369] 真的 bash 工具在跑时主程序换了新版本：新版本按调用编号接回，结果和没换过一样；反向：没跑过的编号说不知道", async () => {
    const running = {
      ownerId: owner,
      runId: `run-${run}`,
      toolCallId: "call-kept-bash",
      maximumOutputBytes: 256 * 1024,
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
    };
    const original = tools.execute({
      ...running,
      tool: "bash",
      hostId: grantA.hostId,
      grant: grantA,
      parameters: { command: "echo kept-first; sleep 8; echo kept-last; exit 7" },
      relativePath: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const next = createProductionComputerTools({
      computers: new UserComputerClient(socketPath),
      runtimeRoot: () => RUNTIME_ROOT,
    });
    const attached = await next.attach?.(running);
    expect(attached).toEqual(await original);
    expect(attached?.isError).toBe(true);
    expect(attached && text(attached)).toContain("kept-first\nkept-last");
    expect(await next.attach?.({ ...running, toolCallId: "call-never" })).toBeUndefined();
  }, 300_000);

  const placeUpload = async (name: string, content: Uint8Array | string) => {
    const source = path.join(root, `upload-${Math.random().toString(16).slice(2)}`);
    await writeFile(source, content);
    return tools.placeFile?.({
      ownerId: owner,
      grant: grantA,
      uploadId: Math.random().toString(16).slice(2).padEnd(40, "0"),
      directory: "uploads/thread-q",
      name,
      source,
      inlineTokens: chatFileInlineTokens(1_000_000),
      deadlineAt: new Date(Date.now() + 300_000).toISOString(),
    });
  };

  it("用户发来的 2.5 MB 文件完整放进电脑，模型看文件卡，用 read 按行号读到最后一行", async () => {
    const lines = ["# 记忆导出"];
    for (let day = 1; lines.join("\n").length < 900_000; day++)
      lines.push(`## 第 ${day} 天`, `今天的记录 ${day}：`.padEnd(400, "葵"));
    lines.push("最后一行：12-12 的最后一条记录");
    const content = `${lines.join("\n")}\n`;
    expect(Buffer.byteLength(content)).toBeGreaterThan(2_500_000);
    const placed = await placeUpload("andy-memory-export.md", content);
    expect(placed?.path).toBe("uploads/thread-q/andy-memory-export.md");
    expect(placed?.text).toBeUndefined();
    expect(placed?.lines).toBe(lines.length);
    const card = renderChatFileCard({
      grant: grantA,
      bytes: Buffer.byteLength(content),
      placed: placed as NonNullable<typeof placed>,
    });
    expect(card).toContain(`${grantA.displayPath}/uploads/thread-q/andy-memory-export.md`);
    expect(card.length).toBeLessThan(chatFileInlineTokens(1_000_000));
    const last = await call(grantA, "read", {
      path: placed?.path,
      offset: placed?.lines,
      limit: 1,
    });
    expect(last.isError).toBe(false);
    expect(text(last)).toContain("最后一行：12-12 的最后一条记录");
    const found = await call(grantA, "grep", { pattern: "第 1000 天", path: "uploads" });
    expect(text(found)).toContain("andy-memory-export.md");
  }, 300_000);

  it("Word、Excel、PowerPoint、PDF 在电脑里转出文字版；旧版 .doc 照实说读不了", async () => {
    const made = await new UserComputerClient(socketPath).exec({
      ownerId: owner,
      argv: [
        "python3",
        "-c",
        [
          "import base64, io, json, docx, openpyxl, pptx",
          "from reportlab.pdfgen import canvas",
          "out = {}",
          "d = docx.Document(); d.add_heading('租房合同', 1); d.add_paragraph('租期两年'); f = io.BytesIO(); d.save(f); out['a.docx'] = f.getvalue()",
          "b = openpyxl.Workbook(); s = b.active; s.title = '账单'; s.append(['日期', '金额']); s.append(['12-01', 30]); f = io.BytesIO(); b.save(f); out['b.xlsx'] = f.getvalue()",
          "p = pptx.Presentation(); slide = p.slides.add_slide(p.slide_layouts[1]); slide.shapes.title.text = 'Quarterly'; f = io.BytesIO(); p.save(f); out['c.pptx'] = f.getvalue()",
          "f = io.BytesIO(); c = canvas.Canvas(f); c.drawString(100, 750, 'Invoice total 42'); c.save(); out['d.pdf'] = f.getvalue()",
          "print(json.dumps({k: base64.b64encode(v).decode() for k, v in out.items()}))",
        ].join("\n"),
      ],
      allowedDomains: [],
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      maxOutputBytes: 4 * 1024 * 1024,
    });
    expect(made.exitCode, new TextDecoder().decode(made.stderr)).toBe(0);
    const files = new Map(
      Object.entries(
        JSON.parse(new TextDecoder().decode(made.stdout)) as Record<string, string>,
      ).map(([name, data]) => [name, Buffer.from(data, "base64")] as const),
    );
    const word = await placeUpload("合同.docx", files.get("a.docx") ?? new Uint8Array());
    expect(word).toMatchObject({ kind: "word", textPath: "uploads/thread-q/合同.docx.txt" });
    expect(word?.text).toContain("租期两年");
    expect(word?.outline).toEqual([[1, "# 租房合同"]]);
    const sheet = await placeUpload("账单.xlsx", files.get("b.xlsx") ?? new Uint8Array());
    expect(sheet?.text).toContain("12-01\t30");
    const slides = await placeUpload("汇报.pptx", files.get("c.pptx") ?? new Uint8Array());
    expect(slides?.text).toContain("Quarterly");
    const pdf = await placeUpload("invoice.pdf", files.get("d.pdf") ?? new Uint8Array());
    expect(pdf?.text).toContain("Invoice total 42");
    const old = await placeUpload("旧合同.doc", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2]));
    expect(old?.unreadable).toBe("old_office_format");
    const copy = await call(grantA, "read", { path: "uploads/thread-q/合同.docx.txt" });
    expect(text(copy)).toContain("租期两年");
  }, 300_000);

  const PHONE_PICTURE =
    "AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAVZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAABegABAAAAAAAAAHsAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAA5waXRtAAAAAAABAAAA1mlwcnAAAAC3aXBjbwAAAHhodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQArQgEBA3AAAAMAkAAAAwAAAwAeoBAgYWW6kkprm4CGgwIAAAMAMgAAAwACEGIAAQAHRAHBcrAiQAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAACAAAAAYAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgQIDBAAAAINtZGF0AAAAdygBr1j5DpJf//aBX/9tfkPnlaMbGX6X/+N29V8QRP+oA6Ukh59RSOVg2gAJhFb/Zh+HpAgc5wp871VTIYw1tIAABjQIzAiAayXXr+UqgFfo2WGsFoAH/Ba/+TVXI82FD5MiYYBSVUACrBxCUE7BSvM8DDuBxvmA";

  it("[ADR-0443] 电脑里的图片：认得出、给模型的大小合适，能从原图裁一块转正放大；看不成的说清原因", async () => {
    const draw = (lines: readonly string[]) =>
      manager.exec({
        ownerId: owner,
        argv: [
          "python3",
          "-c",
          [
            "import os, struct, zlib",
            "from PIL import Image",
            "os.makedirs('/home/himawari/workspace/pictures', exist_ok=True)",
            "os.chdir('/home/himawari/workspace/pictures')",
            ...lines,
          ].join("\n"),
        ],
        allowedDomains: [],
        deadlineAt: new Date(Date.now() + 120_000).toISOString(),
        maxOutputBytes: 65536,
      });
    const made = await draw([
      "wall = Image.new('RGB', (4000, 3000), 'white')",
      "wall.paste((200, 0, 0), (2000, 1500, 2400, 1700))",
      "wall.paste((0, 0, 200), (2400, 1500, 2800, 1700))",
      "wall.save('wall.png')",
      "wall.save('wall.avif')",
      `open('phone.heic', 'wb').write(__import__('base64').b64decode('${PHONE_PICTURE}'))`,
      "mark = Image.Exif()",
      "mark[274] = 6",
      "wall.save('sideways.jpg', exif=mark, quality=95)",
      "wall.resize((9000, 12000)).save('poster.jpg')",
      "open('torn.png', 'wb').write(open('wall.png', 'rb').read()[:400])",
      "open('words.png', 'w').write('not a picture')",
      "def piece(kind, data): return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))",
      "head = piece(b'IHDR', struct.pack('>IIBBBBB', 200000, 200000, 8, 2, 0, 0, 0))",
      "open('bomb.png', 'wb').write(bytes.fromhex('89504e470d0a1a0a') + head + piece(b'IDAT', zlib.compress(b'0')) + piece(b'IEND', b''))",
    ]);
    expect(made.exitCode, new TextDecoder().decode(made.stderr)).toBe(0);
    const look = async (name: string, part?: PicturePart) => {
      const seen = await tools.lookAtPicture?.({
        ownerId: owner,
        runId: "run-pictures",
        relativePath: `pictures/${name}`,
        limits: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4_718_592, jpegQuality: 80 },
        ...(part ? { part } : {}),
        deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      });
      if (!seen) throw new Error("COMPUTER_CANNOT_LOOK");
      return seen;
    };
    const whole = { width: 4000, height: 3000, shownWidth: 2000, shownHeight: 1500 };
    expect(await look("wall.png")).toMatchObject({ ...whole, mediaType: "image/jpeg" });
    expect(await look("wall.avif")).toMatchObject(whole);
    expect(await look("phone.heic")).toMatchObject({ width: 128, height: 96 });
    expect(await look("sideways.jpg")).toMatchObject({
      width: 3000,
      height: 4000,
      shownWidth: 1500,
      shownHeight: 2000,
    });
    expect(await look("poster.jpg")).toMatchObject({ width: 9000, height: 12000 });
    const close = await look("wall.png", {
      left: 0.5,
      top: 0.5,
      right: 0.7,
      bottom: 0.5667,
      turn: 90,
    });
    if ("problem" in close) throw new Error(close.problem);
    expect(close.shownHeight).toBe(1600);
    expect(close.shownHeight / close.shownWidth).toBeCloseTo(4, 0);
    const colours = await manager.exec({
      ownerId: owner,
      argv: [
        "python3",
        "-c",
        "import sys; from PIL import Image; p = Image.open(sys.stdin.buffer).convert('RGB'); print(p.getpixel((p.width // 2, p.height // 8)), p.getpixel((p.width // 2, p.height * 7 // 8)))",
      ],
      stdin: Buffer.from(close.data, "base64"),
      allowedDomains: [],
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      maxOutputBytes: 4096,
    });
    const [, topRed, topBlue, bottomRed, bottomBlue] =
      /\((\d+), \d+, (\d+)\) \((\d+), \d+, (\d+)\)/u.exec(
        new TextDecoder().decode(colours.stdout),
      ) ?? [];
    expect(Number(topBlue)).toBeGreaterThan(Number(topRed));
    expect(Number(bottomRed)).toBeGreaterThan(Number(bottomBlue));
    expect(await look("bomb.png")).toMatchObject({ problem: "too_many_pixels", width: 200000 });
    expect(await look("torn.png")).toMatchObject({ problem: "broken" });
    expect(await look("words.png")).toMatchObject({ problem: "not_picture" });
    expect(await look("gone.png")).toMatchObject({ problem: "missing" });
    expect(await look("../../../../etc/passwd")).toMatchObject({ problem: "outside" });
    expect((await call(grantA, "read", { path: "pictures/wall.png" })).picture).toBe(true);
    expect((await call(grantA, "read", { path: "pictures/words.png" })).picture).toBeUndefined();
  }, 300_000);

  it("加了密码的 PDF、Word 和压缩包，密码对才打开，另一个命令看不到密码", async () => {
    const right = "Sunny-Test-0401";
    const made = await manager.exec({
      ownerId: owner,
      argv: [
        "python3",
        "-c",
        [
          "import io, os, sys, subprocess, docx",
          "from pypdf import PdfReader, PdfWriter",
          "from reportlab.pdfgen import canvas",
          "from msoffcrypto.format.ooxml import OOXMLFile",
          "os.makedirs(sys.argv[2], exist_ok=True); os.chdir(sys.argv[2]); word = sys.argv[1]",
          "f = io.BytesIO(); c = canvas.Canvas(f); c.drawString(100, 750, 'Net pay 412300'); c.save()",
          "w = PdfWriter(clone_from=PdfReader(io.BytesIO(f.getvalue()))); w.encrypt(word, algorithm='AES-256'); w.write('pay.pdf')",
          "open('plain.pdf', 'wb').write(f.getvalue())",
          "d = docx.Document(); d.add_paragraph('Net pay 412300'); b = io.BytesIO(); d.save(b); b.seek(0)",
          "o = open('pay.docx', 'wb'); OOXMLFile(b).encrypt(word, o); o.close()",
          "open('note.txt', 'w').write('Net pay 412300')",
          "subprocess.run(['7z', 'a', '-tzip', '-mem=AES256', '-p' + word, 'pay.zip', 'note.txt'], check=True, stdout=subprocess.DEVNULL)",
        ].join("\n"),
        right,
        `${COMPUTER_WORKSPACE}/locked`,
      ],
      allowedDomains: [],
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      maxOutputBytes: 64 * 1024,
    });
    expect(made.exitCode, new TextDecoder().decode(made.stderr)).toBe(0);
    const files = tools.lockedFiles;
    if (!files) throw new Error("NO_LOCKED_FILES");
    const deadlineAt = () => new Date(Date.now() + 300_000).toISOString();
    const inspect = (name: string) =>
      files.inspect({
        ownerId: owner,
        runId: "run-locked",
        path: `locked/${name}`,
        deadlineAt: deadlineAt(),
      });
    expect(await inspect("plain.pdf")).toBe("open");
    expect(await inspect("none.pdf")).toBe("missing");
    expect(await inspect("note.txt")).toBe("unsupported");
    const open = (name: string, ...passwords: string[]) =>
      files.unlock(
        { ownerId: owner, path: `locked/${name}`, passwords, deadlineAt: deadlineAt() },
        async (opened) =>
          tools.placeFile?.({
            ownerId: owner,
            grant: grantA,
            uploadId: Math.random().toString(16).slice(2).padEnd(40, "0"),
            directory: "locked",
            name: opened.name,
            source: opened.source,
            inlineTokens: chatFileInlineTokens(1_000_000),
            deadlineAt: deadlineAt(),
          }),
      );
    for (const name of ["pay.pdf", "pay.docx", "pay.zip"]) {
      expect(await inspect(name), name).toBe("locked");
      expect(await open(name, "Rainy-Test-0401"), name).toEqual({ state: "wrong_password" });
      const opened = await open(name, "Rainy-Test-0401", "Cloudy-Test-0401", right);
      expect(opened, name).toMatchObject({ state: "opened", used: 2 });
      if (opened.state === "opened" && !name.endsWith(".zip"))
        expect(opened.value?.text, name).toContain("Net pay 412300");
    }
    const left = await manager.exec({
      ownerId: owner,
      argv: ["sh", "-c", `grep -rl "$1" /tmp /home/himawari 2>/dev/null; true`, "look", right],
      allowedDomains: [],
      deadlineAt: deadlineAt(),
      maxOutputBytes: 64 * 1024,
    });
    expect(new TextDecoder().decode(left.stdout).trim()).toBe("");
    const uploaded = await placeUpload(
      "locked.pdf",
      Buffer.from(
        (
          await manager.exec({
            ownerId: owner,
            argv: ["cat", `${COMPUTER_WORKSPACE}/locked/pay.pdf`],
            allowedDomains: [],
            deadlineAt: deadlineAt(),
            maxOutputBytes: 1024 * 1024,
          })
        ).stdout,
      ),
    );
    expect(uploaded?.unreadable).toBe("needs_password");
  }, 600_000);

  const deployCheck = async (runtimeRoot: string) => {
    const template = await readFile(
      path.resolve("scripts/delivery-mode/packet-template/acceptance/S6-computer-check.mjs"),
      "utf8",
    );
    const script = path.join(root, "S6-computer-check.mjs");
    await writeFile(
      script,
      template
        .replaceAll("__PKT_LABEL_UPPER__", "QUALIFICATION")
        .replaceAll("__PKT_LABEL__", `qualification${run}`)
        .replaceAll("__PKT_DATE__", "2026-12-12"),
    );
    const configPath = path.join(root, "config.json");
    await writeFile(configPath, JSON.stringify({ runPolicy: { userComputers: { socketPath } } }));
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [script, configPath, runtimeRoot], { timeout: 600_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const status = await new Promise<number | null>((resolve) => child.once("close", resolve));
    const last = stdout.trim().split("\n").at(-1);
    if (!last) throw new Error(`S6 电脑检查没有输出报告，退出码 ${status}：${stderr.slice(-2000)}`);
    const report = JSON.parse(last) as {
      readonly passed?: boolean;
      readonly failure?: string;
      readonly checks?: readonly { readonly name: string; readonly passed: boolean }[];
    };
    return { status, report };
  };

  it("上线的电脑检查脚本在真实电脑上用新版本的编程工具读写，全部通过", async () => {
    const { status, report } = await deployCheck(RUNTIME_ROOT);
    expect(report.checks?.filter((item) => !item.passed)).toEqual([]);
    expect(report.checks?.map((item) => item.name)).toEqual([
      "computer_runs_commands",
      "computer_runs_under_gvisor",
      "computer_keeps_files_between_calls",
      "other_user_cannot_see_files",
      "network_closed_without_allowed_sites",
      "new_release_coding_tool_writes",
      "new_release_coding_tool_reads",
      "coding_tool_file_lands_in_workspace",
      "coding_tool_home_holds_workspace",
    ]);
    expect(report.passed).toBe(true);
    expect(status).toBe(0);
  }, 900_000);

  it("反向：新版本目录里没有编程工具时，电脑检查失败，不放行上线", async () => {
    const empty = path.join(root, "seeds", "empty-release");
    await mkdir(empty, { recursive: true });
    const { status, report } = await deployCheck(empty);
    expect(status).toBe(1);
    expect(report.failure).toBe("QUALIFICATION_COMPUTER_CHECK_NEW_RUNNER_MISSING");
  }, 120_000);

  it("反向：另一个主人的电脑里读不到这个主人的文件", async () => {
    const own = await call(grantB, "read", { path: "readme.txt" }, stranger);
    expect(text(own)).toContain("stranger");
    const foreign = await call(grantB, "read", { path: "docs/plan.md" }, stranger);
    expect(foreign.isError).toBe(true);
    const shell = await call(
      grantB,
      "bash",
      {
        command:
          "ls /home/himawari/workspace; cat /home/himawari/workspace/notes/today.md 2>&1 || true",
      },
      stranger,
    );
    expect(text(shell)).not.toContain("改过的第一行");
    expect(text(shell)).toContain("readme.txt");
  }, 300_000);
});

toolsDescribe("浏览器在主人自己的浏览器电脑里跑（真实镜像、gVisor 和出网代理）", () => {
  const owner = `browser-${Math.random().toString(16).slice(2, 10)}`;
  let root = "";
  let manager: UserComputerManager;
  let closeServer = async () => {};
  let client: UserComputerClient;
  let browser: ProductionBrowserTools;
  const asked: string[] = [];
  const browserHome = () =>
    computerDiskPaths(path.join(root, "state"), computerKey(owner, "browser")).home;

  afterEach(async ({ task }) => {
    if (task.result?.state !== "fail") return;
    const log = path.join(browserHome(), ".himawari/browser/daemon.log");
    console.log(`BROWSER_LOG\n${(await readFile(log, "utf8")).split("\n").slice(-60).join("\n")}`);
  });

  const use = (toolCallId: string, args: Record<string, unknown>, modelRef = "text-only") =>
    browser.run(
      {
        runId: "run-browser-qualification",
        toolCallId,
        capabilityRef: BROWSER_CAPABILITY_REF,
        arguments: args,
        dataClassification: "private",
        executionDeadlineAt: new Date(Date.now() + 120_000).toISOString(),
        context: { threadId: "thread-browser-qualification", modelRef },
      } as never,
      {
        sendOut: async () => ({ approved: false }),
        refuseSecrets: async () => undefined,
        ...NO_PAYMENT_HOOKS,
        approveCard: async (): Promise<never> => {
          throw new Error("UNEXPECTED_CARD");
        },
        authorizeSites: async () => undefined,
        useSignIn: async ({ site }) => {
          asked.push(site);
          return undefined;
        },
        standsOnMac: async () => false,
        waitForMac: async () => undefined,
        leaveForOwner: async () => undefined,
        tellBeforeOwnerWait: () => undefined,
        markExternalContent: async () => {},
        markPlace: async () => {},
        saveDownload: async (): Promise<never> => {
          throw new Error("UNEXPECTED_DOWNLOAD");
        },
        readUpload: async (): Promise<never> => {
          throw new Error("UNEXPECTED_UPLOAD");
        },
      },
    );

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "himawari-computer-browser-"));
    const socketPath = path.join(root, "computers.sock");
    const configuration = parseUserComputerConfig({
      schemaVersion: "user-computers.v1",
      docker: { executable: dockerExecutable, host: "unix:///var/run/docker.sock" },
      runtime,
      image: { reference: null, digest: toolsImage },
      stateDirectory: path.join(root, "state"),
      socket: { path: socketPath, groupId: null },
      disk: { mode: "loop", sizeBytes: 512 * 1024 * 1024, draftSizeBytes: 512 * 1024 * 1024 },
      resources: { memoryBytes: 1024 * 1024 * 1024, cpus: 1, maxProcesses: 256 },
      admission: { startBytes: 64 * 1024 * 1024, reserveBytes: 0, waitMs: 1000, pollMs: 250 },
      idle: {
        stopAfterMs: 1,
        browserStopAfterMs: 1,
        checkIntervalMs: 3_600_000,
        staleAfterMs: 30 * 86_400_000,
        draftAbandonAfterMs: 86_400_000,
      },
      commandTimeoutMs: 120_000,
      stopGraceSeconds: 1,
      beforeStop: { argv: ["himawari-browser", "stop"], timeoutSeconds: 20 },
      hostPaths: { runtimeRoots: [RUNTIME_ROOT], seedRoots: [path.join(root, "seeds")] },
    });
    manager = new UserComputerManager(configuration);
    const server = await serveUserComputers(manager, socketPath);
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));
    client = new UserComputerClient(socketPath);
    browser = new ProductionBrowserTools({
      ownerId: owner,
      computer: client,
      maxOutputBytes: 8 * 1024 * 1024,
      maxTextChars: 20_000,
      responseReserveMs: 5_000,
      stepImageQuality: 50,
      navigationTimeoutMs: 60_000,
      actionTimeoutMs: 5_000,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      screen: { current: () => undefined },
      settleMs: 500,
      slowAfterMs: 8_000,
      reopenAfterMs: 20_000,
      giveUpAfterMs: 30_000,
      maxDownloadBytes: 1024 * 1024,
      purchases: NO_PURCHASES,
      macWaits: { again: async () => undefined },
      leftHandOvers: { waiting: async () => [], waitingForMac: async () => [] },
      publicKeepMs: 30 * 86_400_000,
      runFinished: async () => false,
      refusalKeepMs: 6 * 3_600_000,
      acceptsImages: (modelRef) => modelRef === "sees-images",
      now: () => Date.now(),
    });
  }, 120_000);

  afterAll(async () => {
    await manager.deleteComputer(owner).catch(() => undefined);
    await closeServer();
    await manager.close();
    await rm(root, { recursive: true, force: true });
  }, 120_000);

  it("正向：打开允许的网站、读到正文、截图交给能看图的模型", async () => {
    const opened = await use("open", {
      action: "open",
      url: "https://example.com/",
    });
    expect(asked).toEqual([]);
    const page = opened.value as { page: { title: string }; text: string };
    expect(page.page.title).toBe("Example Domain");
    expect(page.text).toContain("documentation examples");
    const shot = await use("shot", { action: "screenshot" }, "sees-images");
    expect(shot.images?.[0]?.mimeType).toBe("image/png");
    expect(shot.images?.[0]?.data.length ?? 0).toBeGreaterThan(1000);
  }, 300_000);

  it("[I-261228-mjnl] 浏览器画画面用的内存在内存里，不落到硬盘上", async () => {
    const { execFileSync } = await import("node:child_process");
    const { container } = computerNames(computerKey(owner, "browser"));
    const [sizeKb = 0, usedKb = 0] =
      execFileSync(
        dockerExecutable,
        ["exec", container, "df", "--output=size,used", "-k", "/dev/shm"],
        { encoding: "utf8" },
      )
        .trim()
        .split("\n")[1]
        ?.trim()
        .split(/\s+/u)
        .map(Number) ?? [];
    expect(sizeKb).toBe(512 * 1024);
    expect(usedKb).toBeGreaterThan(0);
  });

  it("点链接去了别的公开网站也照样打开；反向：内网地址照样拒绝", async () => {
    const read = await use("read", { action: "read" });
    const link = /\[((?:f\d+)?e\d+) link /u.exec((read.value as { text: string }).text)?.[1];
    expect(link).toBeDefined();
    const clicked = await use("click", { action: "click", ref: link });
    expect((clicked.value as { page: { url: string } }).page.url).toMatch(/iana\.org/u);
    const inside = use("inside", { action: "open", url: "http://169.254.169.254/" });
    await expect(inside).rejects.toBeInstanceOf(BrowserToolError);
  }, 300_000);

  const watch = () => {
    const channel = client.live({
      ownerId: owner,
      session: createHash("sha256")
        .update("thread-browser-qualification")
        .digest("hex")
        .slice(0, 32),
      maxWidth: 640,
      maxHeight: 480,
      quality: 50,
      controlLimitMs: 600_000,
      controlWarnMs: 0,
      maxFileBytes: 1_000_000,
    });
    const inbox: Record<string, unknown>[] = [];
    let closed = false;
    channel.onMessage((message) => inbox.push({ ...message }));
    channel.onClose(() => {
      closed = true;
    });
    const next = async (type: string) => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const index = inbox.findIndex((message) => message["type"] === type);
        if (index >= 0) return inbox.splice(index, 1)[0] as Record<string, unknown>;
        if (closed || Date.now() > deadline)
          throw new Error(`no ${type}: ${JSON.stringify(inbox.map((m) => m["type"]))}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };
    const frame = async () => {
      const found = await next("frame");
      channel.send({ type: "ack" });
      return found;
    };
    return { channel, next, frame };
  };

  it("实时画面：看得到页面；接手后点按和中文输入进得去，期间 Himawari 自己的动作被拒绝；反向：没接手时点按不算数", async () => {
    await use("live-open", { action: "open", url: "https://www.wikipedia.org/" });
    const read = await use("live-read", { action: "read" });
    const box = /\[((?:f\d+)?e\d+) (?:searchbox|textbox|combobox)/u.exec(
      (read.value as { text: string }).text,
    )?.[1];
    expect(box).toBeDefined();
    await use("live-focus", { action: "click", ref: box });
    const live = watch();
    expect(await live.next("ready")).toMatchObject({ mode: "view" });
    const frame = await live.frame();
    expect(frame["mimeType"]).toBe("image/jpeg");
    expect(Buffer.from(String(frame["data"]), "base64").subarray(0, 3).toString("hex")).toBe(
      "ffd8ff",
    );
    live.channel.send({ type: "text", text: "没接手" });
    expect(await live.next("refused")).toMatchObject({ reason: "BROWSER_NOT_IN_CONTROL" });
    live.channel.send({ type: "control", mode: "takeover" });
    expect(await live.next("control")).toMatchObject({ mode: "takeover" });
    const refused = await use("live-during", { action: "read" }).catch((error: unknown) => error);
    expect((refused as BrowserToolError).code).toBe("BROWSER_USER_IN_CONTROL");
    live.channel.send({ type: "text", text: "向日葵" });
    live.channel.send({ type: "control", mode: "view" });
    expect(await live.next("control")).toMatchObject({ mode: "view" });
    const after = await use("live-after", { action: "read" });
    expect((after.value as { text: string }).text).toContain("向日葵");
    expect((after.value as { text: string }).text).not.toContain("没接手");
    live.channel.close();
  }, 300_000);

  it("反向：跑命令的电脑里读不到浏览器的资料目录，也连不到它的控制口", async () => {
    expect(await readdir(path.join(browserHome(), ".himawari/browser"))).toEqual(
      expect.arrayContaining(["profile", "daemon.pid"]),
    );
    const probe = await client.exec({
      ownerId: owner,
      argv: [
        "sh",
        "-c",
        "test ! -e ~/.himawari/browser && ! find / -xdev -name control.sock 2>/dev/null | grep -q . && ! find / -xdev -path '*/Default/Cookies' 2>/dev/null | grep -q .; echo $?",
      ],
      allowedDomains: [],
      deadlineAt: new Date(Date.now() + 120_000).toISOString(),
      maxOutputBytes: 64 * 1024,
    });
    expect(decode(probe.stdout)).toBe("0\n");
  }, 300_000);

  it("[ADR-0381] 关机前把浏览器收好，网站数据留在主人自己的磁盘上，再开机回到停下的那一页", async () => {
    const memory = (await manager.status()).map((item) => [item.ownerKey, item.memoryBytes]);
    console.log(`COMPUTER_MEMORY_BYTES ${JSON.stringify(memory)}`);
    expect([...(await manager.stopIdle())].sort()).toEqual(
      [computerKey(owner), computerKey(owner, "browser")].sort(),
    );
    const data = path.join(browserHome(), ".himawari/browser");
    expect(await readdir(path.join(data, "profile/Default"))).toContain("Preferences");
    const again = await use("again", { action: "read" });
    expect((again.value as { page: { url: string } }).page.url).toMatch(/wikipedia\.org/u);
  }, 300_000);
});
