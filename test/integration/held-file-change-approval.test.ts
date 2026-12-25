import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
} from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, expect, it } from "vitest";
import {
  ContextExternalContent,
  externalEventOrigin,
} from "../../apps/agent-service/src/context-external-content.js";
import {
  allowanceNotOffered,
  OwnerAllowances,
} from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import type { ProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.js";
import { productionFileChangeAsker } from "../../apps/agent-service/src/production-file-change-approvals.js";
import {
  FILE_CHANGE_CAPABILITY_REF,
  heldNote,
  ProductionFileChanges,
} from "../../apps/agent-service/src/production-file-changes.js";
import { ProductionFilesControl } from "../../apps/agent-service/src/production-files-control.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import {
  applyPendingChange,
  type DraftPaths,
  dropPendingChange,
  prepareDraftLayers,
  readPendingFile,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const GAME = "plants-vs-zombies.html";
const REPORT = { scope: "workspace", skipNames: [".git"], limit: 50, hashLimitBytes: 1 << 20 };
const PENDING_UNTIL = new Date(Date.parse(T1) + 86_400_000).toISOString();
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function computer() {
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
  await writeFile(path.join(lower, "workspace", GAME), "<html>pvz</html>\n");
  await mkdir(path.join(paths.view, "workspace"), { recursive: true });
  await writeFile(path.join(paths.view, "workspace", GAME), "<html>pvz</html>\n");
  await prepareDraftLayers(paths, T1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const edit = async (text: string | null) => {
    const view = path.join(paths.view, "workspace", GAME);
    const upper = path.join(paths.upper, "workspace", GAME);
    await mkdir(path.dirname(upper), { recursive: true });
    if (text === null) await rm(view);
    else {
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
  const real = () => readFile(path.join(lower, "workspace", GAME), "utf8").catch(() => null);
  const elsewhere = (text: string) => writeFile(path.join(lower, "workspace", GAME), text);
  return { files, edit, real, elsewhere };
}

async function setup(outsideEvent: boolean) {
  const resource = await openRepository();
  const { repository } = resource;
  cleanups.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  if (outsideEvent) {
    const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    handle
      .prepare(
        "UPDATE triggers SET source_type = 'external_event' WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)",
      )
      .run(RUN_ID);
    handle.close();
  }
  const store = repository.authorizationStore();
  const now = T1;
  const clock = { now: () => now };
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:held:${++sequence}` };
  const registry = productionToolActionRegistry();
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const ownerScope = new OwnerScopeAuthorization({
    externalContent: new ContextExternalContent({
      configuration: scope,
      state: repository,
      source,
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    }),
    allowances: new OwnerAllowances({
      configuration: scope,
      state: repository,
      store,
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    }),
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source,
    installedCapabilities: { inspect: async () => undefined },
    registry,
    ledger: repository.actionLedger(),
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "held-test@v1": new Uint8Array(32).fill(7) }),
    activeKey: { keyRef: "held-test", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const saveCopy = async (key: string, bytes: Uint8Array, mediaType = "text/html") => {
    const ref = `copy:${key}`;
    await repository.payloadStore(OWNER_ID, AGENT_ID).put(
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
  const original = await saveCopy("original-pvz", Buffer.from("<html>pvz</html>\n"));
  const artifacts = repository.threadArtifacts();
  await artifacts.register({
    ...scope,
    artifact: {
      id: "artifact-pvz",
      threadId: THREAD_ID,
      runId: RUN_ID,
      toolCallId: "call-write-pvz",
      source: "write",
      path: GAME,
      kind: "web",
      mediaType: "text/html",
      sizeBytes: 17,
      sha256: null,
      copyRef: original.ref,
      overlapped: false,
      createdAt: T1,
    },
  });
  const changes = new ProductionFileChanges({
    scope,
    store: artifacts,
    ledger: repository.actionLedger(),
    ids,
    now: clock.now,
    ask: productionFileChangeAsker({ ownerScope, registry }),
    outsideRun: async (runId) => externalEventOrigin(await source.read(runId as never)) !== null,
    warn: () => {},
  });
  const step = async (files: ProductionComputerFiles, toolCallId: string) => {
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
      source: "bash",
      saveCopy,
      dataClassification: "private",
    });
    await changes.record({
      threadId: THREAD_ID,
      runId: RUN_ID,
      toolCallId,
      source: "bash",
      grant: {} as never,
      settled,
      reader: files.reader(OWNER_ID, PENDING_UNTIL),
      saveCopy,
      files,
    });
    return settled;
  };
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const respond = async (pending: GovernedApprovalRequest, decision: "approved" | "denied") => {
    const intent = pending.intentSnapshot as GovernedActionIntent;
    const grant =
      decision === "approved"
        ? new GrantService({ store, clock, ids }).create({
            kind: "one_time",
            intent,
            approvalRequestId: pending.id,
            expiresAt: intent.expiresAt,
            maxUses: 1,
            maxTotalCostMicros: 0,
            scope: {
              capabilityRef: intent.capabilityRef,
              capabilityVersion: intent.capabilityVersion,
              operations: [intent.operation],
              exactResourceRef: intent.resourceRef,
              resourceIdentities: [...intent.resourceRefs],
              resourcePrefixes: [],
              maxDataClassification: intent.dataClassification,
              sideEffects: [intent.sideEffect],
              maxCostMicrosPerUse: 0,
              maxFrequency: intent.frequency,
              disclosure: intent.disclosure,
              recipients: [...intent.recipients],
              credentialOrAccessChange: false,
            },
          })
        : undefined;
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response:
        decision === "approved" && grant
          ? { decision, grant, recentAuthenticationRef: null }
          : { decision: "denied" },
    } as never);
  };
  const fileEntries = async () =>
    (await repository.actionLedger().list({ ...scope, limit: 50 })).filter(
      (entry) => entry.capabilityRef === FILE_CHANGE_CAPABILITY_REF,
    );
  const artifact = () => artifacts.latest({ ...scope, threadId: THREAD_ID, path: GAME });
  const held = async (approvalRequestId: string, at = now) => {
    const control = new ProductionFilesControl({
      contentSearch: { payloads: () => repository.payloadStore(OWNER_ID, AGENT_ID), protector },
      configuration: scope,
      store: artifacts,
      labels: repository.fileLabels(),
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
  const otherRun = async (text: string) => {
    const copy = await saveCopy("other-run-pvz", Buffer.from(text));
    await artifacts.register({
      ...scope,
      artifact: {
        id: "artifact-pvz-other",
        threadId: THREAD_ID,
        runId: RUN_ID,
        toolCallId: "call-other",
        source: "edit",
        path: GAME,
        kind: "web",
        mediaType: "text/html",
        sizeBytes: text.length,
        sha256: null,
        copyRef: copy.ref,
        overlapped: false,
        createdAt: now,
      },
    });
  };
  return { changes, step, approvals, respond, fileEntries, artifact, held, otherRun };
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
