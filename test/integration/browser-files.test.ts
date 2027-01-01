import { mkdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HostDirectoryGrant, RuntimeToolInvocation } from "@himawari-agent/application";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { COMPUTER_WORKSPACE } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, expect, it } from "vitest";
import { ProductionBrowserFiles } from "../../apps/agent-service/src/production-browser-files.js";
import { createProductionComputerTools } from "../../apps/agent-service/src/production-computer-tools.js";
import { ProductionFileChanges } from "../../apps/agent-service/src/production-file-changes.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";
import { localFileComputer } from "../support/local-file-computer.js";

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

async function filesOnThisMachine() {
  const resource = await openRepository();
  const { repository } = resource;
  cleanups.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const machine = await localFileComputer(T1);
  cleanups.push(machine.close);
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
  const files = new ProductionBrowserFiles({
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
  return { files, machine, repository, protector };
}

const invocation = (toolCallId: string) =>
  ({
    runId: RUN_ID,
    toolCallId,
    dataClassification: "private",
    executionDeadlineAt: new Date(Date.parse(T1) + 60_000).toISOString(),
    context: { threadId: THREAD_ID, modelRef: "model" },
  }) as unknown as RuntimeToolInvocation;

it("[I-261220-qou7] keeps a file a page gave in Himawari's own workspace, shows its words, and lists it with the user's files", async () => {
  const { files, machine, repository, protector } = await filesOnThisMachine();
  const save = (toolCallId: string, name: string, text: string) =>
    files.save({
      invocation: invocation(toolCallId),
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
  expect(first.card).toContain("/srv/work/downloads/_账单 2026.csv");
  expect(first.card).toContain("12-01,1200");
  const second = await save("call-2", "../账单 2026.csv", "日期,金额\n12-02,80\n");
  expect(second.card).toContain("/srv/work/downloads/_账单 2026 (2).csv");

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

it("[ADR-0443] 从网上取来看的原图留在工作目录，标明是看过的；同一张再看一次不存第二份", async () => {
  const { files, machine, repository, protector } = await filesOnThisMachine();
  const original = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(900)]);
  const look = (toolCallId: string) =>
    files.bring({
      runId: RUN_ID,
      threadId: THREAD_ID,
      toolCallId,
      deadlineAt: new Date(Date.parse(T1) + 60_000).toISOString(),
      dataClassification: "private",
      name: "menu.png",
      version: "https://shop.example.org/menu.png",
      source: original,
      inlineTokens: 0,
      lookedAtOnly: true,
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
  const first = await look("look-1");
  const again = await look("look-2");
  expect(again.placed.path).toBe(first.placed.path);
  expect(await readFile(path.join(machine.workspace, first.placed.path))).toEqual(original);
  const listed = await repository.threadArtifacts().list({
    ...scope,
    threadId: THREAD_ID,
    kind: null,
    latestOnly: true,
    search: null,
    before: null,
    limit: 50,
  });
  expect(listed.items.map((item) => [item.path, item.source])).toEqual([
    [first.placed.path, "web"],
  ]);
});

it("[I-261220-qou7] reads a file this run just made, by the place Himawari knows it under, to give to a web page", async () => {
  const { files, machine } = await filesOnThisMachine();
  await mkdir(path.join(machine.draft, "out"));
  await writeFile(path.join(machine.draft, "out/履历 2026.pdf"), "%PDF resume");
  const read = (file: string) => files.read(invocation("call-3"), file);
  for (const place of [
    "out/履历 2026.pdf",
    "/srv/work/out/履历 2026.pdf",
    `${COMPUTER_WORKSPACE}/out/履历 2026.pdf`,
  ])
    expect(await read(place)).toEqual({
      name: "履历 2026.pdf",
      bytes: Buffer.from("%PDF resume"),
    });

  await writeFile(path.join(machine.draft, "huge.bin"), "");
  await truncate(path.join(machine.draft, "huge.bin"), 33 * 1024 * 1024);
  for (const [place, code] of [
    ["out/none.pdf", "FILE_NOT_FOUND"],
    ["out", "FILE_NOT_FOUND"],
    ["../.ssh/id_ed25519", "FILE_OUTSIDE_WORKSPACE"],
    ["/etc/passwd", "FILE_OUTSIDE_WORKSPACE"],
    ["huge.bin", "FILE_TOO_LARGE"],
  ] as const)
    await expect(read(place)).rejects.toMatchObject({ code });
});

it("[I-261223-xkg9] never says a download was kept when another task just saved a file of that name", async () => {
  const { files, machine, repository } = await filesOnThisMachine();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await mkdir(path.join(machine.workspace, "downloads"), { recursive: true });
  await writeFile(path.join(machine.workspace, "downloads/bill.csv"), "theirs");
  await expect(
    files.save({
      invocation: invocation("call-clash"),
      name: "bill.csv",
      bytes: new TextEncoder().encode("mine"),
      saveCopy: unused,
    }),
  ).rejects.toMatchObject({ code: "FILE_CHANGED_BY_ANOTHER_TASK" });
  expect(await readFile(path.join(machine.workspace, "downloads/bill.csv"), "utf8")).toBe("theirs");
  expect(
    await repository.threadArtifacts().list({
      ...scope,
      threadId: THREAD_ID,
      kind: null,
      latestOnly: true,
      search: null,
      before: null,
      limit: 50,
    }),
  ).toMatchObject({ items: [] });
});
