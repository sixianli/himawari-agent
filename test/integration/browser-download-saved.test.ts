import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostDirectoryGrant, RuntimeToolInvocation } from "@himawari-agent/application";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  COMPUTER_WORKSPACE,
  type UserComputerDrafts,
  type UserComputerExecInput,
  type UserComputers,
  type UserComputerWorkspaces,
} from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, expect, it } from "vitest";
import { ProductionBrowserDownloads } from "../../apps/agent-service/src/production-browser-downloads.js";
import { createProductionComputerTools } from "../../apps/agent-service/src/production-computer-tools.js";
import { ProductionFileChanges } from "../../apps/agent-service/src/production-file-changes.js";
import {
  type DraftPaths,
  prepareDraftLayers,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const GRANT = { id: "grant-work", displayPath: "/srv/work" } as HostDirectoryGrant;
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const unused = async (): Promise<never> => {
  throw new Error("UNUSED");
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function computerOnThisMachine() {
  const root = await mkdtemp(path.join(tmpdir(), "browser-download-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const lower = path.join(root, "home");
  const paths: DraftPaths = {
    root: path.join(root, "draft"),
    upper: path.join(root, "draft", "upper"),
    work: path.join(root, "draft", "work"),
    view: path.join(root, "view"),
    state: path.join(root, "draft", "state.json"),
  };
  await mkdir(path.join(lower, "workspace"), { recursive: true });
  await mkdir(path.join(paths.view, "workspace"), { recursive: true });
  await prepareDraftLayers(paths, T1);
  const placedIn: (string | undefined)[] = [];
  const settles: string[] = [];
  const computers = {
    seedWorkspace: async () => ({ seeded: false }),
    exec: async (input: UserComputerExecInput) => {
      if (input.argv.includes("himawari-place") || input.argv[0] === "python3")
        placedIn.push(input.draft);
      const workspace = path.join(input.draft ? paths.view : lower, "workspace");
      const [program, ...args] = input.argv.map((word) =>
        word === COMPUTER_WORKSPACE ? workspace : word,
      );
      const child = spawn(program as string, args, { cwd: workspace });
      const collect = (stream: NodeJS.ReadableStream) => {
        const parts: Buffer[] = [];
        stream.on("data", (part: Buffer) => parts.push(part));
        return parts;
      };
      const stdout = collect(child.stdout);
      const stderr = collect(child.stderr);
      child.stdin.end(input.stdin ?? new Uint8Array());
      const exitCode = await new Promise<number>((resolve) =>
        child.once("close", (code) => resolve(code ?? 1)),
      );
      return {
        exitCode,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        truncated: false,
      };
    },
    settleDraft: async (input: { settleId: string; hold?: never; report?: never }) => {
      settles.push(input.settleId);
      await cp(path.join(paths.view, "workspace"), path.join(paths.upper, "workspace"), {
        recursive: true,
      });
      return settleDraft({
        lower,
        paths,
        settleId: input.settleId,
        report: input.report as never,
        pendingUntil: T1,
        ...(input.hold ? { hold: input.hold } : {}),
      });
    },
    closeDraft: unused,
    applyDraftChange: unused,
    dropDraftChange: unused,
    readDraftChange: unused,
  } as unknown as UserComputers & UserComputerWorkspaces & UserComputerDrafts;
  const workspace = path.join(lower, "workspace");
  return { computers, workspace, placedIn, settles };
}

it("[I-261220-qou7] keeps a file a page gave in Himawari's own workspace, shows its words, and lists it with the user's files", async () => {
  const resource = await openRepository();
  const { repository } = resource;
  cleanups.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const machine = await computerOnThisMachine();
  const computer = createProductionComputerTools({
    computers: machine.computers,
    runtimeRoot: () => "/runtime",
  });
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:download:${++sequence}` };
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "download@v1": new Uint8Array(32).fill(7) }),
    activeKey: { keyRef: "download", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const downloads = new ProductionBrowserDownloads({
    ownerId: OWNER_ID,
    computer,
    fileChanges: new ProductionFileChanges({
      scope,
      store: repository.threadArtifacts(),
      ledger: repository.actionLedger(),
      ids,
      now: () => T1,
    }),
    grant: async () => GRANT,
    inlineTokens: async () => 1_000,
    now: () => Date.parse(T1),
  });
  const save = (toolCallId: string, name: string, text: string) =>
    downloads.save({
      invocation: {
        runId: RUN_ID,
        toolCallId,
        dataClassification: "private",
        executionDeadlineAt: new Date(Date.parse(T1) + 60_000).toISOString(),
        context: { threadId: THREAD_ID, modelRef: "model" },
      } as unknown as RuntimeToolInvocation,
      name,
      bytes: new TextEncoder().encode(text),
      saveCopy: async (key, bytes, mediaType) => {
        const ref = `copy:${toolCallId}:${key}`;
        await repository.payloadStore(OWNER_ID, AGENT_ID).put(
          await protector.protect({
            ...scope,
            ref,
            dataClassification: "private",
            contentType: mediaType,
            plaintext: bytes,
            createdAt: T1,
          }),
        );
        return { ref };
      },
    });

  const first = await save("call-1", "../账单 2026.csv", "日期,金额\n12-01,1200\n");
  expect(first).toContain("/srv/work/downloads/_账单 2026.csv");
  expect(first).toContain("12-01,1200");
  const second = await save("call-2", "../账单 2026.csv", "日期,金额\n12-02,80\n");
  expect(second).toContain("/srv/work/downloads/_账单 2026 (2).csv");

  expect(machine.placedIn).toEqual([RUN_ID, RUN_ID, RUN_ID, RUN_ID]);
  expect(new Set(machine.settles).size).toBe(2);
  expect(await readFile(path.join(machine.workspace, "downloads/_账单 2026.csv"), "utf8")).toBe(
    "日期,金额\n12-01,1200\n",
  );
  const listed = await repository.threadArtifacts().list({
    ...scope,
    threadId: THREAD_ID,
    kind: null,
    latestOnly: true,
    search: null,
    before: null,
    limit: 50,
  });
  expect(listed.items.map((item) => item.path).sort()).toEqual([
    "downloads/_账单 2026 (2).csv",
    "downloads/_账单 2026.csv",
  ]);
  expect(listed.items.every((item) => item.copyRef !== null)).toBe(true);
});
