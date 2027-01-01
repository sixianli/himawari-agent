import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  ContextExternalContent,
  externalEventOrigin,
} from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import type { ProductionComputerFiles } from "../../apps/agent-service/src/production-computer-tools.js";
import { productionFileChangeAsker } from "../../apps/agent-service/src/production-file-change-approvals.js";
import {
  FILE_CHANGE_CAPABILITY_REF,
  ProductionFileChanges,
} from "../../apps/agent-service/src/production-file-changes.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "./sqlite-capability-invocation-fixture.js";

export const THREAD_ID = "thread-capability-invocation";
export const GAME = "plants-vs-zombies.html";
const _REPORT = { scope: "workspace", skipNames: [".git"], limit: 50, hashLimitBytes: 1 << 20 };
export const PENDING_UNTIL = new Date(Date.parse(T1) + 86_400_000).toISOString();
export const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

function ownerAsked(
  handle: ReturnType<typeof openQualifiedDatabase>,
  { id, runId, threadId }: { id: string; runId: string; threadId: string },
) {
  handle
    .prepare(
      `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence, role,
         content_ref, classification, committed_at, run_id, message_status)
       SELECT ?, owner_id, agent_id, id, 0, message_watermark + 1, 'owner',
         'payload-capability-invocation-trigger', 'private', ?, ?, 'committed'
       FROM threads WHERE id = ?`,
    )
    .run(id, T1, runId, threadId);
  handle
    .prepare("UPDATE threads SET message_watermark = message_watermark + 1 WHERE id = ?")
    .run(threadId);
}

export async function fileChangeRound(
  outsideEvent: boolean,
  cleanUp: (cleanup: () => Promise<void>) => void,
) {
  const resource = await openRepository();
  const { repository } = resource;
  cleanUp(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  if (outsideEvent)
    handle
      .prepare(
        "UPDATE triggers SET source_type = 'external_event' WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)",
      )
      .run(RUN_ID);
  else ownerAsked(handle, { id: "fixture-source", runId: RUN_ID, threadId: THREAD_ID });
  handle.close();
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
  const fileChangeAsker = productionFileChangeAsker({ ownerScope, registry });
  const changes = new ProductionFileChanges({
    scope,
    store: artifacts,
    ledger: repository.actionLedger(),
    ids,
    now: clock.now,
    ask: () => fileChangeAsker,
    outsideRun: async (runId) => externalEventOrigin(await source.read(runId as never)) !== null,
    warn: () => {},
  });
  const step = async (
    files: ProductionComputerFiles,
    toolCallId: string,
    { runId, threadId }: { runId: string; threadId: string } = {
      runId: RUN_ID,
      threadId: THREAD_ID,
    },
  ) => {
    const hold = await changes.holdFor(runId);
    const settled = await files.settle({
      ownerId: OWNER_ID,
      runId,
      settleId: toolCallId,
      ...(hold ? { hold } : {}),
    });
    changes.remember(runId, {
      threadId,
      grant: {} as never,
      source: "bash",
      saveCopy,
      dataClassification: "private",
    });
    await changes.record({
      threadId,
      runId,
      toolCallId,
      source: "bash",
      grant: {} as never,
      settled,
      reader: files.reader(OWNER_ID, new Date(Date.now() + 60_000).toISOString()),
      saveCopy,
      files,
    });
    return settled;
  };
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const respond = async (
    pending: GovernedApprovalRequest,
    decision: "approved" | "denied",
    keptFiles?: readonly string[],
  ) => {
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
          ? { decision, grant, recentAuthenticationRef: null, ...(keptFiles ? { keptFiles } : {}) }
          : { decision: "denied" },
    } as never);
  };
  const fileEntries = async () =>
    (await repository.actionLedger().list({ ...scope, limit: 50 })).filter(
      (entry) => entry.capabilityRef === FILE_CHANGE_CAPABILITY_REF,
    );
  const artifact = () => artifacts.latest({ ...scope, threadId: THREAD_ID, path: GAME });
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
  const yours = async (
    name: string,
    text: string,
    { threadId = THREAD_ID, copy = true }: { threadId?: string; copy?: boolean } = {},
  ) => {
    const bytes = Buffer.from(text);
    await artifacts.register({
      ...scope,
      artifact: {
        id: `artifact-${name}`,
        threadId,
        runId: RUN_ID,
        toolCallId: `call-yours-${name}`,
        source: "upload",
        path: name,
        kind: "web",
        mediaType: "text/html",
        sizeBytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        copyRef: copy ? (await saveCopy(`yours-${name}`, bytes)).ref : null,
        overlapped: false,
        createdAt: now,
      },
    });
  };
  const begin = (round: {
    readonly runId: string;
    readonly threadId?: string;
    readonly openedBy?: string;
    readonly returns?: string;
    readonly outside?: true;
  }) => {
    const threadId = round.threadId ?? THREAD_ID;
    const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    try {
      if (round.openedBy) {
        handle
          .prepare(
            `INSERT INTO threads (id, owner_id, agent_id, revision, status, created_at, updated_at)
             VALUES (?, ?, ?, 0, 'open', ?, ?)`,
          )
          .run(threadId, OWNER_ID, AGENT_ID, T1, T1);
        handle
          .prepare(
            `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
               opened_by_run_id, brief_ref, result_ref, classification, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'm', ?, ?, 'brief', NULL, 'private', 'open', ?, ?)`,
          )
          .run(threadId, OWNER_ID, AGENT_ID, THREAD_ID, threadId, round.openedBy, T1, T1);
      }
      handle
        .prepare(
          `INSERT INTO triggers (id, owner_id, agent_id, thread_id, idempotency_key, source_type,
             source_id, payload_ref, source_proof_ref, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'payload-capability-invocation-trigger', 'fixture-proof', ?)`,
        )
        .run(
          `trigger-${round.runId}`,
          OWNER_ID,
          AGENT_ID,
          threadId,
          `trigger-${round.runId}`,
          round.outside ? "external_event" : "user_message",
          `source-${round.runId}`,
          T1,
        );
      handle
        .prepare(
          `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
             status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'running', ?, ?)`,
        )
        .run(
          round.runId,
          OWNER_ID,
          AGENT_ID,
          threadId,
          `session-${round.runId}`,
          `trigger-${round.runId}`,
          T1,
          T1,
        );
      if (!round.outside) ownerAsked(handle, { id: `source-${round.runId}`, ...round, threadId });
      const arrive = handle.prepare(
        `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
           external_content, from_owner, priority, subthread_id, status, run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '1', ?, 0, 5, ?, 'delivered', ?, ?, ?)`,
      );
      if (round.returns)
        arrive.run(
          `result-${round.runId}`,
          OWNER_ID,
          AGENT_ID,
          "subthread",
          `result:${round.runId}`,
          1,
          round.returns,
          round.runId,
          T1,
          T1,
        );
      if (round.outside)
        arrive.run(
          `mail-${round.runId}`,
          OWNER_ID,
          AGENT_ID,
          "new_mail",
          `mail:${round.runId}`,
          1,
          null,
          round.runId,
          T1,
          T1,
        );
    } finally {
      handle.close();
    }
    return { runId: round.runId, threadId };
  };
  const files = async () =>
    (
      await artifacts.list({
        ...scope,
        threadId: null,
        kind: null,
        search: null,
        before: null,
        limit: 50,
      })
    ).items;
  return {
    begin,
    yours,
    files,
    artifacts,
    repository,
    protector,
    saveCopy,
    changes,
    step,
    approvals,
    respond,
    fileEntries,
    artifact,
    otherRun,
  };
}
