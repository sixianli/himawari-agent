import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  parseUserComputerConfig,
  serveUserComputers,
  UserComputerClient,
  UserComputerManager,
} from "@himawari-agent/runtime-sandbox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.ts";
import { fileChangeRound, scope, THREAD_ID } from "../fixtures/file-change-round.js";
import { OWNER_ID, RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

const computerDescribe =
  process.env["HIMAWARI_COMPUTER_QUALIFICATION"] === "1" ? describe : describe.skip;
const DISK_BYTES = 64 * 1024 * 1024;
const OWNERS_FILE = "holiday-photos.html";
const LOOKED_AT = ["check-phone.html", "check-wide.html"];

computerDescribe("[ADR-0446] 自己这件事里新建的文件自己收走（真实云电脑）", () => {
  const cleanups: (() => Promise<void>)[] = [];
  let client: UserComputerClient;

  const inComputer = async (script: string, draft?: string) => {
    const done = await client.exec({
      ownerId: OWNER_ID,
      argv: ["sh", "-c", script],
      allowedDomains: [],
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      maxOutputBytes: 64 * 1024,
      ...(draft ? { draft } : {}),
    });
    expect(Buffer.from(done.stderr).toString()).toBe("");
    return Buffer.from(done.stdout).toString();
  };

  beforeAll(async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-own-files-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const socketPath = path.join(root, "computers.sock");
    for (const directory of ["runtimes", "seeds"])
      await mkdir(path.join(root, directory), { recursive: true });
    const manager = new UserComputerManager(
      parseUserComputerConfig({
        schemaVersion: "user-computers.v1",
        docker: {
          executable: process.env["HIMAWARI_CONTAINER_DOCKER_CLI"] ?? "/usr/bin/docker",
          host: "unix:///var/run/docker.sock",
        },
        runtime: process.env["HIMAWARI_COMPUTER_RUNTIME"] ?? "runc",
        image: {
          reference: "docker.io/library/alpine",
          digest: "sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc",
        },
        stateDirectory: path.join(root, "state"),
        socket: { path: socketPath, groupId: null },
        disk: { mode: "loop", sizeBytes: DISK_BYTES, draftSizeBytes: DISK_BYTES },
        resources: { memoryBytes: 256 * 1024 * 1024, cpus: 0.5, maxProcesses: 128 },
        admission: { startBytes: 64 * 1024 * 1024, reserveBytes: 0, waitMs: 1500, pollMs: 250 },
        idle: {
          stopAfterMs: 900_000,
          browserStopAfterMs: 900_000,
          checkIntervalMs: 60_000,
          staleAfterMs: 30 * 86_400_000,
          draftAbandonAfterMs: 86_400_000,
        },
        commandTimeoutMs: 60_000,
        stopGraceSeconds: 1,
        beforeStop: null,
        hostPaths: {
          runtimeRoots: [path.join(root, "runtimes")],
          seedRoots: [path.join(root, "seeds")],
        },
      }),
    );
    cleanups.push(() => manager.close());
    const server = await serveUserComputers(manager, socketPath);
    cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
    cleanups.push(() => manager.deleteComputer(OWNER_ID));
    client = new UserComputerClient(socketPath);
  }, 120_000);

  afterAll(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }, 120_000);

  it("自查时抄进工作目录的截图自己删，一张卡都不发；反向：你早就放着的文件照样先问，真文件不动", async () => {
    const round = await fileChangeRound(false, (cleanup) => cleanups.push(cleanup));
    const files = createProductionComputerFiles({ computers: client });
    const now = { runId: RUN_ID, threadId: THREAD_ID };
    await inComputer(`mkdir -p workspace && echo yours > workspace/${OWNERS_FILE}`);

    await inComputer(
      `cd workspace && ${LOOKED_AT.map((name) => `echo ${name} > ${name}`).join(" && ")} && echo more >> ${OWNERS_FILE}`,
      RUN_ID,
    );
    const made = await round.step(files, "call-look", now);
    expect(made.changes.map(({ path: file, kind }) => [file, kind]).sort()).toEqual([
      ["check-phone.html", "created"],
      ["check-wide.html", "created"],
      [OWNERS_FILE, "modified"],
    ]);

    await inComputer(`cd workspace && rm ${LOOKED_AT.join(" ")} ${OWNERS_FILE}`, RUN_ID);
    const removed = await round.step(files, "call-tidy", now);
    expect(
      removed.changes.map(({ path: file, kind, pending }) => [file, kind, pending === true]).sort(),
    ).toEqual([
      ["check-phone.html", "deleted", false],
      ["check-wide.html", "deleted", false],
      [OWNERS_FILE, "deleted", true],
    ]);
    const cards = await round.approvals();
    expect(cards).toHaveLength(1);
    expect(await round.artifacts.held({ ...scope, approvalId: cards[0]?.id ?? "" })).toMatchObject([
      { kind: "deleted", state: "pending", path: OWNERS_FILE },
    ]);
    expect((await inComputer("ls workspace")).trim().split("\n")).toEqual([OWNERS_FILE]);
    expect((await round.fileEntries()).map((entry) => entry.preview)).toEqual([OWNERS_FILE]);
    await files.close({ ownerId: OWNER_ID, runId: RUN_ID });
  }, 180_000);

  it("同一件事先后要删你的两个文件：一张卡；留下的那个还在，点了删的那个真没了", async () => {
    const round = await fileChangeRound(false, (cleanup) => cleanups.push(cleanup));
    const files = createProductionComputerFiles({ computers: client });
    const now = round.begin({ runId: "run-two-of-yours" });
    await inComputer("mkdir -p workspace && printf trip > workspace/trip.html");
    await inComputer("printf menu > workspace/menu.html");
    await round.yours("trip.html", "trip");
    await round.yours("menu.html", "menu");

    await inComputer("rm workspace/trip.html", now.runId);
    await round.step(files, "call-rm-trip", now);
    await inComputer("rm workspace/menu.html", now.runId);
    await round.step(files, "call-rm-menu", now);
    const cards = await round.approvals();
    expect(cards).toHaveLength(1);
    const [card] = cards;
    if (!card) throw new Error("no card");
    expect(card.display?.bodyPreview).toMatch(/^删了也能找回/u);
    await files.close({ ownerId: OWNER_ID, runId: now.runId });

    await round.respond(card, "approved", ["menu.html"]);
    expect(await round.changes.answered(card.id, "approved", files, ["menu.html"])).toEqual([
      "applied",
      "dropped",
    ]);
    const left = (await inComputer("ls workspace")).trim().split("\n");
    expect(left).toContain("menu.html");
    expect(left).not.toContain("trip.html");
  }, 180_000);
});
