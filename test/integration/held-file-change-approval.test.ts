import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GovernedActionIntent, GovernedApprovalRequest } from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { afterEach, expect, it } from "vitest";
import { allowanceNotOffered } from "../../apps/agent-service/src/owner-allowances.js";
import type { ProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.js";
import { heldNote } from "../../apps/agent-service/src/production-file-changes.js";
import { ProductionFilesControl } from "../../apps/agent-service/src/production-files-control.js";
import {
  applyPendingChange,
  type DraftPaths,
  dropPendingChange,
  prepareDraftLayers,
  readPendingFile,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";
import {
  fileChangeRound,
  GAME,
  PENDING_UNTIL,
  scope,
  THREAD_ID,
} from "../fixtures/file-change-round.js";
import {
  AGENT_ID,
  OWNER_ID,
  RUN_ID,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const REPORT = { scope: "workspace", skipNames: [".git"], limit: 50, hashLimitBytes: 1 << 20 };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function computer(alreadyThere: Readonly<Record<string, string>> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "held-file-"));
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
  for (const [name, text] of Object.entries({ [GAME]: "<html>pvz</html>\n", ...alreadyThere })) {
    await writeFile(path.join(lower, "workspace", name), text);
    await writeFile(path.join(paths.view, "workspace", name), text);
  }
  await prepareDraftLayers(paths, T1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const edit = async (text: string | null, name = GAME) => {
    const view = path.join(paths.view, "workspace", name);
    const upper = path.join(paths.upper, "workspace", name);
    await mkdir(path.dirname(upper), { recursive: true });
    if (text === null) {
      await rm(view);
      await rm(upper, { force: true });
    } else {
      await writeFile(view, text);
      await writeFile(upper, text);
    }
  };
  const files = {
    trials: {
      inspect: async () => ({ changes: [], truncated: false }),
      read: async () => null,
      put: async () => undefined,
      drop: async () => undefined,
    },
    settle: (input) =>
      settleDraft({
        lower,
        paths,
        settleId: input.settleId,
        report: REPORT,
        pendingUntil: PENDING_UNTIL,
        ...(input.hold ? { hold: input.hold } : {}),
      }),
    tell: async () => ({ latest: [], waiting: [] }),
    heardBefore: () => [],
    close: () => Promise.resolve({ changes: [], truncated: false, pendingUntil: null }),
    apply: (input) =>
      applyPendingChange({
        lower,
        paths,
        scope: "workspace",
        path: input.path,
        hashLimitBytes: REPORT.hashLimitBytes,
        timeoutMs: 5_000,
      }),
    drop: (input) =>
      dropPendingChange({ lower, paths, scope: "workspace", path: input.path, timeoutMs: 5_000 }),
    readChange: async (input) => {
      const file = await readPendingFile({
        paths,
        scope: "workspace",
        path: input.path,
        maxBytes: input.maxBytes,
      });
      return file.content === null ? null : Buffer.from(file.content, "base64");
    },
    reader: () => ({
      readFile: async ({ relativePath }) =>
        new Uint8Array(await readFile(path.join(lower, "workspace", relativePath))),
      inspectEntry: async ({ relativePath }) =>
        (await stat(path.join(lower, "workspace", relativePath)).catch(() => null))
          ? ("file" as const)
          : null,
    }),
    trash: () => {
      throw new Error("UNUSED");
    },
    writer: () => {
      throw new Error("not used");
    },
  } as ProductionComputerFiles;
  const real = (name = GAME) =>
    readFile(path.join(lower, "workspace", name), "utf8").catch(() => null);
  const elsewhere = (text: string) => writeFile(path.join(lower, "workspace", GAME), text);
  return { files, edit, real, elsewhere };
}

async function setup(outsideEvent: boolean) {
  const round = await fileChangeRound(outsideEvent, (cleanup) => cleanups.push(cleanup));
  const held = async (approvalRequestId: string, at = T1) => {
    const control = new ProductionFilesControl({
      contentSearch: {
        payloads: () => round.repository.payloadStore(OWNER_ID, AGENT_ID),
        protector: round.protector,
      },
      configuration: scope,
      store: round.artifacts,
      labels: round.repository.fileLabels(),
      threadTitle: async () => null,
      clock: { now: () => at },
    });
    const snapshot = gatewayV2MessageSchema.parse(
      await control.query(
        gatewayV2MessageSchema.parse({
          schemaVersion: "gateway.v2",
          kind: "query",
          type: "files.held.read",
          messageId: "message-held",
          correlationId: "correlation-held",
          causationId: null,
          dataClassification: "private",
          risk: "low",
          authorizationRef: null,
          scope,
          authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
          actor: { actorType: "owner", actorId: OWNER_ID },
          payload: { approvalRequestId },
        }) as never,
        { authentication: { ownerId: OWNER_ID } } as never,
      ),
    );
    if (snapshot.type !== "files.held.snapshot") throw new Error(snapshot.type);
    return snapshot.payload;
  };
  return { ...round, held };
}

it("[I-261216-l8rv] 重放 12-15 18:11 收件箱那一轮删游戏文件：删除扣在草稿里、发同意卡，点不要后文件原样", async () => {
  const s = await setup(true);
  const c = await computer();
  await c.edit(null);
  const settled = await s.step(c.files, "call-rm-pvz");
  expect(settled.changes).toMatchObject([{ path: GAME, kind: "deleted", pending: true }]);
  expect(heldNote(settled)).toContain(GAME);
  expect(await c.real()).toBe("<html>pvz</html>\n");
  expect((await s.artifact())?.deletedAt).toBeNull();
  expect(await s.fileEntries()).toEqual([]);
  const [card] = await s.approvals();
  expect(card).toMatchObject({ status: "pending", expiresAt: PENDING_UNTIL });
  expect(card?.intentSnapshot.capabilityRef).toBe("workspace.file.apply");
  expect(allowanceNotOffered(card?.intentSnapshot as GovernedActionIntent)).toBe(
    "ALLOWANCE_ACTION_ASKS_EVERY_TIME",
  );
  const shown = await s.held((card as GovernedApprovalRequest).id);
  expect(shown).toMatchObject({
    change: "deleted",
    state: "pending",
    current: { fileId: "artifact-pvz", name: GAME },
    expiresAt: PENDING_UNTIL,
    kind: "lines",
    added: 0,
    removed: 1,
    afterLineCount: 0,
  });
  expect(shown.hunks.flatMap((hunk) => hunk.lines.map((line) => line.change))).toEqual(["removed"]);

  expect(await s.held((card as GovernedApprovalRequest).id, PENDING_UNTIL)).toMatchObject({
    state: "expired",
  });

  await s.respond(card as GovernedApprovalRequest, "denied");
  expect(await s.changes.answered((card as GovernedApprovalRequest).id, "denied", c.files)).toBe(
    "dropped",
  );
  expect(await c.real()).toBe("<html>pvz</html>\n");
  expect((await s.artifact())?.deletedAt).toBeNull();
  expect(await s.fileEntries()).toEqual([]);
  expect(await s.held((card as GovernedApprovalRequest).id)).toMatchObject({ state: "dropped" });
});

it("[I-261216-l8rv] 外来事件轮改你的文件：同意后才收进真文件，登记新版本，做过的事写明是你同意的", async () => {
  const s = await setup(true);
  const c = await computer();
  await c.edit("<html>yard defense</html>\n");
  const settled = await s.step(c.files, "call-edit-pvz");
  expect(settled.changes).toMatchObject([{ path: GAME, kind: "modified", pending: true }]);
  expect(await c.real()).toBe("<html>pvz</html>\n");
  const [card] = await s.approvals();
  const shown = await s.held((card as GovernedApprovalRequest).id);
  expect(shown).toMatchObject({ change: "modified", state: "pending", added: 1, removed: 1 });
  expect(
    shown.hunks.flatMap((hunk) =>
      hunk.lines.map((line) => [line.change, line.parts.map((part) => part.text).join("")]),
    ),
  ).toEqual([
    ["removed", "<html>pvz</html>"],
    ["added", "<html>yard defense</html>"],
  ]);

  await s.respond(card as GovernedApprovalRequest, "approved");
  expect(await s.changes.answered((card as GovernedApprovalRequest).id, "approved", c.files)).toBe(
    "applied",
  );
  expect(await c.real()).toBe("<html>yard defense</html>\n");
  expect(await s.artifact()).toMatchObject({
    version: 2,
    copyRef: expect.stringContaining("copy:"),
  });
  expect(await s.fileEntries()).toMatchObject([
    { preview: GAME, basis: "approved", basisRef: (card as GovernedApprovalRequest).id },
  ]);
  expect(await s.changes.answered((card as GovernedApprovalRequest).id, "approved", c.files)).toBe(
    "applied",
  );
  expect(await s.fileEntries()).toHaveLength(1);
});

it("[I-261216-l8rv] 等你回答时文件被别的改动改过：点同意不覆盖，按现在的样子重算差异、换一张新卡再问", async () => {
  const s = await setup(true);
  const c = await computer();
  await c.edit("<html>yard defense</html>\n");
  await s.step(c.files, "call-edit-pvz");
  const [first] = (await s.approvals()) as GovernedApprovalRequest[];
  await new Promise((resolve) => setTimeout(resolve, 20));
  await c.elsewhere("<html>pvz night</html>\n");
  await s.otherRun("<html>pvz night</html>\n");

  await s.respond(first as GovernedApprovalRequest, "approved");
  expect(await s.changes.answered((first as GovernedApprovalRequest).id, "approved", c.files)).toBe(
    "changed",
  );
  expect(await c.real()).toBe("<html>pvz night</html>\n");
  expect(await s.fileEntries()).toEqual([]);
  const again = (await s.approvals()).find(
    (card) => card.id !== (first as GovernedApprovalRequest).id && card.status === "pending",
  ) as GovernedApprovalRequest;
  expect(again).toBeDefined();
  expect(JSON.stringify(again.display)).toContain("已经被别的改动改过");
  const shown = await s.held(again.id);
  expect(shown).toMatchObject({
    state: "pending",
    current: { fileId: "artifact-pvz-other" },
    added: 1,
    removed: 1,
  });
  expect(
    shown.hunks.flatMap((hunk) =>
      hunk.lines.map((line) => line.parts.map((part) => part.text).join("")),
    ),
  ).toEqual(["<html>pvz night</html>", "<html>yard defense</html>"]);
  expect(await s.held((first as GovernedApprovalRequest).id)).toMatchObject({ state: "changed" });

  await s.respond(again, "approved");
  expect(await s.changes.answered(again.id, "approved", c.files)).toBe("applied");
  expect(await c.real()).toBe("<html>yard defense</html>\n");
  expect(await s.fileEntries()).toMatchObject([{ basis: "approved", basisRef: again.id }]);
});

it("[I-261216-l8rv] 反向：你自己让它做的这一轮改你的文件，照常当场收进，不发卡", async () => {
  const s = await setup(false);
  const c = await computer();
  await c.edit("<html>v2</html>\n");
  const settled = await s.step(c.files, "call-edit-own");
  expect(settled.changes).toMatchObject([{ path: GAME, kind: "modified", pending: false }]);
  expect(heldNote(settled)).toBeNull();
  expect(await c.real()).toBe("<html>v2</html>\n");
  expect(await s.approvals()).toEqual([]);
});

const SHOT = "looked-at-phone.html";

it("[I-270101-zb76] 这一轮自己建的文件自己删：不扣、不发卡、不进做过的事，真文件删掉、副本和“已删”留着", async () => {
  const s = await setup(false);
  const c = await computer();
  await c.edit("<p>first look</p>\n", SHOT);
  await s.step(c.files, "call-copy-shot");
  await c.edit("<p>second look</p>\n", SHOT);
  await s.step(c.files, "call-copy-shot-again");
  expect(await c.real(SHOT)).toBe("<p>second look</p>\n");
  expect((await s.fileEntries()).map((entry) => entry.preview)).toEqual([SHOT, SHOT]);

  await c.edit(null, SHOT);
  const settled = await s.step(c.files, "call-rm-shot");
  expect(settled.changes).toMatchObject([{ path: SHOT, kind: "deleted", pending: false }]);
  expect(heldNote(settled)).toBeNull();
  expect(await s.approvals()).toEqual([]);
  expect(await c.real(SHOT)).toBeNull();
  expect(await s.fileEntries()).toEqual([]);
  const versions = (await s.files()).filter((file) => file.path === SHOT);
  expect(versions).toHaveLength(2);
  for (const version of versions)
    expect(version).toMatchObject({
      deletedAt: T1,
      deletedToolCallId: "call-rm-shot",
      copyRef: expect.stringContaining("copy:"),
    });
});

it("[I-270101-zb76] 派出去的子任务建的，主对话收到结果后删，也算同一件事；别的一轮来删同一个文件就先问", async () => {
  const s = await setup(false);
  const c = await computer();
  const helper = s.begin({ runId: "run-helper", threadId: "thread-helper", openedBy: RUN_ID });
  await c.edit("<p>draft</p>\n", SHOT);
  await s.step(c.files, "call-helper-draft", helper);
  const again = s.begin({ runId: "run-after-helper", returns: "thread-helper" });
  await c.edit(null, SHOT);
  const settled = await s.step(c.files, "call-clean-up", again);
  expect(settled.changes).toMatchObject([{ path: SHOT, kind: "deleted", pending: false }]);
  expect(await s.approvals()).toEqual([]);
  expect((await s.files()).filter((file) => file.path === SHOT && !file.deletedAt)).toEqual([]);
  expect(await s.fileEntries()).toEqual([]);

  await c.edit("<p>kept</p>\n", SHOT);
  await s.step(c.files, "call-helper-draft-two", helper);
  const other = s.begin({ runId: "run-another-matter" });
  await c.edit(null, SHOT);
  const asked = await s.step(c.files, "call-rm-from-elsewhere", other);
  expect(asked.changes).toMatchObject([{ path: SHOT, kind: "deleted", pending: true }]);
  expect(await s.approvals()).toHaveLength(1);
  expect(await c.real(SHOT)).toBe("<p>kept</p>\n");
});

it.each([
  ["你传来的", "upload"],
  ["你点撤回找回来的", "undo"],
] as const)("[I-270101-zb76] 反向：%s文件，哪怕记在同一轮，删之前照样问", async (_, source) => {
  const s = await setup(false);
  const c = await computer();
  await c.edit("<p>yours</p>\n", SHOT);
  await s.step(c.files, "call-first-version");
  await s.artifacts.register({
    ...scope,
    artifact: {
      id: `artifact-${source}`,
      threadId: THREAD_ID,
      runId: RUN_ID,
      toolCallId: "call-arrived",
      source,
      path: SHOT,
      kind: "web",
      mediaType: "text/html",
      sizeBytes: 13,
      sha256: null,
      copyRef: null,
      overlapped: false,
      createdAt: T1,
    },
  });
  await c.edit(null, SHOT);
  const settled = await s.step(c.files, "call-rm-yours");
  expect(settled.changes).toMatchObject([{ path: SHOT, kind: "deleted", pending: true }]);
  expect(await s.approvals()).toHaveLength(1);
  expect(await c.real(SHOT)).toBe("<p>yours</p>\n");
});

it("[ADR-0446] 反向：一封邮件和子任务结果一起送到的那一轮，不能借“同一件事”删你让它做的文件；自己这轮建的可以", async () => {
  const s = await setup(false);
  const c = await computer();
  const helper = s.begin({ runId: "run-helper", threadId: "thread-helper", openedBy: RUN_ID });
  await c.edit("<p>for you</p>\n", SHOT);
  await s.step(c.files, "call-helper-made", helper);
  const mixed = s.begin({ runId: "run-mail", returns: "thread-helper", outside: true });
  await c.edit("<p>notes</p>\n", "mail-notes.html");
  await s.step(c.files, "call-mail-notes", mixed);
  await c.edit(null, "mail-notes.html");
  await c.edit(null, SHOT);
  const settled = await s.step(c.files, "call-mail-rm", mixed);
  expect(settled.changes.map(({ path: file, pending }) => [file, pending]).sort()).toEqual([
    [SHOT, true],
    ["mail-notes.html", false],
  ]);
  expect(await c.real(SHOT)).toBe("<p>for you</p>\n");
  expect(await c.real("mail-notes.html")).toBeNull();
});

it("[ADR-0446] 反向：外来的事改你已有的文件，照旧先问", async () => {
  const s = await setup(false);
  const c = await computer();
  const mail = s.begin({ runId: "run-mail-only", outside: true });
  await c.edit("<html>yard defense</html>\n");
  const settled = await s.step(c.files, "call-mail-edit", mail);
  expect(settled.changes).toMatchObject([{ path: GAME, kind: "modified", pending: true }]);
  expect(await c.real()).toBe("<html>pvz</html>\n");
  expect(await s.approvals()).toHaveLength(1);
});

it("[ADR-0446] 反向：云电脑里早就有、但没登记过的文件，这一轮改过再删，也先问", async () => {
  const s = await setup(false);
  const c = await computer({ "old-notes.html": "<p>old notes</p>\n" });
  await c.edit("<p>new notes</p>\n", "old-notes.html");
  const edited = await s.step(c.files, "call-edit-old");
  expect(edited.changes).toMatchObject([{ kind: "modified", pending: false, conflict: false }]);
  await c.edit(null, "old-notes.html");
  const settled = await s.step(c.files, "call-rm-old");
  expect(settled.changes).toMatchObject([{ kind: "deleted", pending: true }]);
  expect(await s.approvals()).toHaveLength(1);
  expect(await c.real("old-notes.html")).toBe("<p>new notes</p>\n");
});
