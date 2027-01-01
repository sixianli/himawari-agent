import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ThreadCommandService } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, expect, it } from "vitest";
import { externalEventOrigin } from "../../apps/agent-service/src/context-external-content.js";
import type { ProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.js";
import {
  fileChangeNoteId,
  ProductionFileChangeNotes,
  unsavedFilesNoteId,
} from "../../apps/agent-service/src/production-file-change-notes.js";
import { ProductionFileChanges } from "../../apps/agent-service/src/production-file-changes.js";
import { threadMessageFilesReader } from "../../apps/agent-service/src/production-message-files.js";
import {
  type DraftPaths,
  prepareDraftLayers,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";
import { type AskedJudgment, startJudgmentService } from "../fixtures/judgment-service.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const GAME = "yard-defense.html";
const REPORT = { scope: "workspace", skipNames: [".git"], limit: 50, hashLimitBytes: 1 << 20 };
const PENDING_UNTIL = new Date(Date.parse(T1) + 86_400_000).toISOString();
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function computer() {
  const root = await mkdtemp(path.join(tmpdir(), "file-note-"));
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
  await writeFile(path.join(lower, "workspace", GAME), "<html>one level</html>\n");
  await mkdir(path.join(paths.view, "workspace"), { recursive: true });
  await writeFile(path.join(paths.view, "workspace", GAME), "<html>one level</html>\n");
  await prepareDraftLayers(paths, T1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const write = async (name: string, text: string) => {
    await writeFile(path.join(paths.view, "workspace", name), text);
    const upper = path.join(paths.upper, "workspace", name);
    await mkdir(path.dirname(upper), { recursive: true });
    await writeFile(upper, text);
  };
  const files = {
    settle: (input: { settleId: string; hold?: Parameters<typeof settleDraft>[0]["hold"] }) =>
      settleDraft({
        lower,
        paths,
        settleId: input.settleId,
        report: REPORT,
        pendingUntil: PENDING_UNTIL,
        ...(input.hold ? { hold: input.hold } : {}),
      }),
    close: () => Promise.resolve({ changes: [], truncated: false, pendingUntil: null }),
    drop: () => Promise.resolve(),
    readChange: () => Promise.resolve(null),
    reader: () => ({
      readFile: async ({ relativePath }: { relativePath: string }) =>
        new Uint8Array(await readFile(path.join(lower, "workspace", relativePath))),
      inspectEntry: async ({ relativePath }: { relativePath: string }) =>
        (await stat(path.join(lower, "workspace", relativePath)).catch(() => null))
          ? ("file" as const)
          : null,
    }),
  } as unknown as ProductionComputerFiles;
  return { files, write };
}

async function setup(outsideEvent: boolean, answer?: (asked: AskedJudgment) => unknown) {
  const resource = await openRepository(true);
  const { repository } = resource;
  cleanups.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  const copy = (table: string, fixed: Record<string, string>, id: string) => {
    const columns = (handle.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
      ({ name }) => name,
    );
    const kept = columns.filter((name) => !(name in fixed));
    handle
      .prepare(
        `INSERT INTO ${table} (${[...Object.keys(fixed), ...kept].join(", ")}) SELECT ${[
          ...Object.keys(fixed).map(() => "?"),
          ...kept,
        ].join(", ")} FROM ${table} WHERE id = ?`,
      )
      .run(...Object.values(fixed), id);
  };
  const trigger = (
    handle.prepare("SELECT trigger_id FROM runs WHERE id = ?").get(RUN_ID) as {
      trigger_id: string;
    }
  ).trigger_id;
  copy("triggers", { id: "trigger-earlier", idempotency_key: "trigger-earlier" }, trigger);
  copy("runs", { id: "run-earlier", trigger_id: "trigger-earlier" }, RUN_ID);
  if (outsideEvent)
    handle
      .prepare(
        "UPDATE triggers SET source_type = 'external_event' WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)",
      )
      .run(RUN_ID);
  handle.close();
  let now = T1;
  const later = () => {
    now = new Date(Date.parse(now) + 1_000).toISOString();
  };
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:note:${++sequence}` };
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "note-test@v1": new Uint8Array(32).fill(5) }),
    activeKey: { keyRef: "note-test", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const saveCopy = async (key: string, bytes: Uint8Array, mediaType = "text/html") => {
    const ref = `copy:${key}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        dataClassification: "private",
        contentType: mediaType,
        plaintext: bytes,
        createdAt: now,
      }),
    );
    return { ref };
  };
  const artifacts = repository.threadArtifacts();
  await artifacts.register({
    ...scope,
    artifact: {
      id: "artifact-game-1",
      threadId: THREAD_ID,
      runId: "run-earlier",
      toolCallId: "call-write-game",
      source: "write",
      path: GAME,
      kind: "web",
      mediaType: "text/html",
      sizeBytes: 23,
      sha256: null,
      copyRef: (await saveCopy("game-1", Buffer.from("<html>one level</html>\n"))).ref,
      overlapped: false,
      createdAt: T1,
    },
  });
  const threads = repository.threadRepository();
  const commands = new ThreadCommandService({
    repository: threads,
    clock: { now: () => now },
    authority: () => SERVICE_AUTHORITY.product,
  });
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const failures: unknown[] = [];
  const judging = answer && (await startJudgmentService({ kinds: ["ownRecord"], answer }));
  if (judging) cleanups.push(() => judging.close());
  if (judging)
    await payloads.put(
      await protector.protect({
        ...scope,
        ref: "started:nightly",
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: Buffer.from("每晚看一遍有没有新版本，记到你自己的更新记录里"),
        createdAt: now,
      }),
    );
  const notes = new ProductionFileChangeNotes({
    scope,
    store: artifacts,
    threads,
    commands,
    payloads,
    protector,
    now: () => now,
    ...(judging
      ? {
          ownRecords: {
            judge: judging.judge,
            source: {
              read: async (runId) => {
                const started = await source.read(runId);
                return started && { ...started, payloadRef: "started:nightly" as never };
              },
            },
            protector,
            onFailure: (error: unknown) => failures.push(error),
          },
        }
      : {}),
  });
  const changes = new ProductionFileChanges({
    scope,
    store: artifacts,
    ledger: repository.actionLedger(),
    ids,
    now: () => now,
    ask: () => ({
      ask: async ({ askUntil }) => ({ id: "approval-held", expiresAt: askUntil }),
      amend: async () => null,
      withdraw: async () => undefined,
    }),
    outsideRun: async (runId) => externalEventOrigin(await source.read(runId as never)) !== null,
    notes,
    warn: () => {},
  });
  const step = async (files: ProductionComputerFiles, toolCallId: string) => {
    later();
    const hold = await changes.holdFor(RUN_ID);
    const settled = await files.settle({
      ownerId: OWNER_ID,
      runId: RUN_ID,
      settleId: toolCallId,
      ...(hold ? { hold } : {}),
    });
    changes.remember(RUN_ID, {
      threadId: THREAD_ID,
      grant: {} as never,
      source: "write",
      saveCopy,
      dataClassification: "private",
    });
    await changes.record({
      threadId: THREAD_ID,
      runId: RUN_ID,
      toolCallId,
      source: "write",
      grant: {} as never,
      settled,
      reader: files.reader(OWNER_ID, PENDING_UNTIL),
      saveCopy,
      files,
    });
    return settled;
  };
  const say = async (text: string) => {
    later();
    const ref = `said:${++sequence}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: Buffer.from(text),
        createdAt: now,
      }),
    );
    await commands.postAgentMessage({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      threadId: THREAD_ID as never,
      runId: RUN_ID,
      messageId: `message:said:${sequence}` as never,
      idempotencyKey: `said:${sequence}`,
      contentRef: ref as never,
      dataClassification: "private",
      resultRef: ref as never,
      afterRunEnded: true,
    });
  };
  const end = async (files: ProductionComputerFiles) => {
    later();
    return changes.closeRun(RUN_ID, files);
  };
  const messages = () => threads.listMessages(OWNER_ID, AGENT_ID, THREAD_ID as never, 0, 50);
  const shownFiles = async () => {
    const listed = await messages();
    const files = await threadMessageFilesReader(artifacts, threads).files({
      ...scope,
      threadId: THREAD_ID,
      messages: listed,
    });
    return listed
      .filter((message) => files.has(message.id))
      .map((message) => ({
        role: message.role,
        id: message.id,
        files: (files.get(message.id) ?? []).map((file) => [file.name, file.version]),
      }));
  };
  const noteText = async (kind: "said" | "unsaved" = "said") => {
    const payload = await payloads.get(`files-${kind}:${RUN_ID}` as never);
    if (!payload) return null;
    return new TextDecoder().decode(await protector.unprotect({ ...scope, payload }));
  };
  return { step, say, end, messages, shownFiles, noteText, notes, judging, failures };
}

it("[I-261216-l8rv] 你让改的那一轮写完文件后中途停下、没说话：轮结束补一条系统消息，文件卡挂在它下面", async () => {
  const s = await setup(false);
  const c = await computer();
  await c.write(GAME, "<html>three levels</html>\n");
  await c.write("levels.json", '[{"level":1},{"level":2},{"level":3}]\n');
  await s.step(c.files, "call-edit-game");
  expect(await s.end(c.files)).toBe(0);

  const note = (await s.messages()).find((message) => message.id === fileChangeNoteId(RUN_ID));
  expect(note).toMatchObject({ role: "system", status: "committed", runId: RUN_ID });
  expect(await s.noteText()).toBe(
    "这一轮改了 2 个文件，Himawari 没提：levels.json、yard-defense.html",
  );
  expect(await s.shownFiles()).toEqual([
    {
      role: "system",
      id: fileChangeNoteId(RUN_ID),
      files: [
        ["yard-defense.html", 2],
        ["levels.json", 1],
      ],
    },
  ]);

  expect(await s.notes.tell(RUN_ID, THREAD_ID)).toBe(0);
  expect(
    (await s.messages()).filter((message) => message.id === fileChangeNoteId(RUN_ID)),
  ).toHaveLength(1);
});

it("[I-261216-l8rv] 改完文件后说过一句看得见的话：不补消息，文件卡照常挂在那句话下面", async () => {
  const s = await setup(false);
  const c = await computer();
  await c.write(GAME, "<html>three levels</html>\n");
  await s.step(c.files, "call-edit-game");
  await s.say("改好了，现在有三关。");
  await s.end(c.files);

  expect(
    (await s.messages()).some(
      (message) =>
        message.role === "system" &&
        message.runId === RUN_ID &&
        message.id === fileChangeNoteId(RUN_ID),
    ),
  ).toBe(false);
  expect(await s.noteText()).toBeNull();
  expect(await s.shownFiles()).toEqual([
    { role: "agent", id: "message:said:2", files: [["yard-defense.html", 2]] },
  ]);
});

it("[I-261216-l8rv] 重放 12-15 收件箱那一轮：改你的文件扣下发卡、不进补话；新建的文件没提就补一条", async () => {
  const s = await setup(true);
  const c = await computer();
  await c.write(GAME, "<html>yard defense</html>\n");
  await c.write("wps-login-check.md", "# WPS 登录检查\n");
  const settled = await s.step(c.files, "call-bash");
  expect(settled.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: GAME, pending: true }),
      expect.objectContaining({ path: "wps-login-check.md", pending: false }),
    ]),
  );
  await s.end(c.files);

  expect(await s.noteText()).toBe("这一轮新建了 1 个文件，Himawari 没提：wps-login-check.md");
  expect(await s.shownFiles()).toEqual([
    { role: "system", id: fileChangeNoteId(RUN_ID), files: [["wps-login-check.md", 1]] },
  ]);
});

const SURE = { own_record: 95, tell: 95 };
const says =
  (choices: Readonly<Record<string, keyof typeof SURE>>, confidence?: number) =>
  ({ data }: AskedJudgment) => ({
    answers: (data["items"] as { id: string; path: string }[]).map(({ id, path: file }) => {
      const choice = choices[file] ?? "tell";
      return { id, choice, confidence: confidence ?? SURE[choice] };
    }),
  });

it("只改了 Himawari 自己的记录：聊天里不冒一行，判断时看得到文件名、开头和这一轮怎么开始的", async () => {
  const s = await setup(false, says({ "update-log.md": "own_record" }));
  const c = await computer();
  await c.write("update-log.md", "# 查过的版本\n12-29 没有新版本\n");
  await s.step(c.files, "call-log");
  await s.end(c.files);
  expect(await s.noteText()).toBeNull();
  expect((await s.messages()).some((message) => message.id === fileChangeNoteId(RUN_ID))).toBe(
    false,
  );
  expect(s.failures).toEqual([]);
  expect(s.judging?.asked).toHaveLength(1);
  expect(s.judging?.asked[0]?.data).toMatchObject({
    started: "每晚看一遍有没有新版本，记到你自己的更新记录里",
    items: [{ path: "update-log.md", change: "new", opening: "# 查过的版本\n12-29 没有新版本\n" }],
  });
});

it("[I-261216-l8rv] 反向：里面有一个是你的文件、拿不准、判断连不上，都照旧提一句", async () => {
  const log = { "update-log.md": "own_record" } as const;
  for (const [answer, files] of [
    [says(log), ["update-log.md", GAME]],
    [says(log, 70), ["update-log.md"]],
    [says({}), ["update-log.md"]],
    [() => null, ["update-log.md"]],
  ] as const) {
    const s = await setup(false, answer);
    const c = await computer();
    for (const file of files) await c.write(file, "<html>three levels</html>\n");
    await s.step(c.files, "call-edit");
    await s.end(c.files);
    expect(await s.noteText()).toContain("Himawari 没提：");
    for (const file of files) expect(await s.noteText()).toContain(file);
    expect(s.judging?.asked.length).toBeGreaterThan(0);
  }
});

it("这一轮没改文件：不补消息", async () => {
  const s = await setup(false);
  const c = await computer();
  await s.step(c.files, "call-read");
  await s.end(c.files);
  expect(await s.noteText()).toBeNull();
  expect((await s.messages()).some((message) => message.id === fileChangeNoteId(RUN_ID))).toBe(
    false,
  );
});

it("[I-261223-xkg9] 轮结束时最后的改动没存上：补一条系统消息写明哪些文件；反向：都存上了、或只是工作目录外的，就不补", async () => {
  const change = (file: string, conflict: boolean) => ({
    path: file,
    kind: "modified" as const,
    sha256Before: null,
    sha256After: null,
    sizeBytes: 1,
    conflict,
    pending: false,
  });
  const endWith = async (changes: readonly ReturnType<typeof change>[]) => {
    const s = await setup(false);
    const c = await computer();
    await c.write(GAME, "<html>three levels</html>\n");
    await s.step(c.files, "call-edit-game");
    await s.say("改好了，现在有三关。");
    await s.end({
      ...c.files,
      close: async () => ({ changes, truncated: false, pendingUntil: null }),
    });
    return s;
  };
  const told = await endWith([change("site/plan.md", true), change("~/.config/tool.ini", true)]);
  expect(await told.noteText("unsaved")).toBe(
    "这一轮最后对 1 个文件的改动没有存进去，因为别的任务先改了它们，没有盖掉：plan.md",
  );
  expect(
    (await told.messages()).find((message) => message.id === unsavedFilesNoteId(RUN_ID)),
  ).toMatchObject({ role: "system", status: "committed", runId: RUN_ID });
  for (const changes of [[], [change("~/.config/tool.ini", true)]])
    expect(await (await endWith(changes)).noteText("unsaved")).toBeNull();
});
