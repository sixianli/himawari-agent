import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ACTION_HOLD_UNASKED_MINIMUM_SECONDS,
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type ProactiveMailOutgoing,
  RESULTS_NOT_TOLD,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import { announcingHolds } from "../../apps/agent-service/src/production-action-control.js";
import { ProductionConnectAsks } from "../../apps/agent-service/src/production-connect-asks.js";
import { productionMailAttachmentFiles } from "../../apps/agent-service/src/production-mail-attachments.js";
import {
  MAIL_SEND_CAPABILITY_REF,
  type MailSendOutcome,
  ProductionMailSend,
} from "../../apps/agent-service/src/production-mail-send.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_START,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";
import { newProtector } from "./data-export-fixture.ts";

const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface HoldOptions {
  readonly seconds: number;
  readonly whileWaiting?: (waitedMs: number) => Promise<void>;
}

async function setup(
  outcome: MailSendOutcome | (() => MailSendOutcome) = {
    kind: "sent",
    messageId: "m-1",
    threadId: "t-1",
    account: "andy@gmail.com",
  },
  hold?: HoldOptions,
  withFiles = false,
  ownerAddresses: readonly string[] = [],
  trialFiles: Readonly<Record<string, Uint8Array>> | undefined = undefined,
) {
  const sent: ProactiveMailOutgoing[] = [];
  const asking = { wanted: true, drawsTheCard: true };
  const resource = await openRepository();
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, 'thread-capability-invocation', 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, T1, RUN_ID);
  database.close();
  const { repository } = resource;
  closers.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  let now = T1;
  const clock = { now: () => now };
  const advance = (milliseconds: number) => {
    now = new Date(Date.parse(now) + milliseconds).toISOString();
  };
  const protector = newProtector();
  let fileSequence = 0;
  const addFile = async (
    filePath: string,
    bytes: Uint8Array,
    mediaType = "application/pdf",
    deleted = false,
    threadId = "thread-capability-invocation",
  ) => {
    const ref = `payload-mail-file-${++fileSequence}`;
    await repository.payloadStore(OWNER_ID, AGENT_ID).put(
      await protector.protect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        ref,
        dataClassification: "private",
        contentType: mediaType,
        plaintext: bytes,
        createdAt: T1,
      } as never),
    );
    const registered = await repository.threadArtifacts().register({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      artifact: {
        id: `thread-artifact:00000000-0000-4000-8000-00000000000${fileSequence}`,
        threadId,
        runId: RUN_ID,
        toolCallId: `call-file-${fileSequence}`,
        source: "bash",
        path: filePath,
        kind: "other",
        mediaType,
        sizeBytes: bytes.byteLength,
        sha256: "a".repeat(64),
        copyRef: ref,
        overlapped: false,
        createdAt: T1,
      },
    });
    if (deleted)
      await repository.threadArtifacts().markDeleted({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        paths: [filePath],
        runId: "run-capability-invocation",
        toolCallId: "call-delete",
        deletedAt: T1,
      });
    return registered.artifact;
  };
  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:app-action:${++sequence}` };
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    clock,
  });
  const allowances = new OwnerAllowances({
    configuration: scope,
    state: repository,
    store,
    clock,
  });
  let waited = 0;
  const heldThreads: string[] = [];
  const build = () => {
    const ownerScope = new OwnerScopeAuthorization({
      externalContent,
      allowances,
      configuration: scope,
      store,
      audit: repository.auditLedger(),
      state: repository,
      source,
      registry,
      ledger: announcingHolds(repository.actionLedger(), (threadId) => heldThreads.push(threadId)),
      ...(hold
        ? {
            hold: {
              seconds: async () => hold.seconds,
              sleep: async (milliseconds: number) => {
                advance(milliseconds);
                waited += milliseconds;
                await hold.whileWaiting?.(waited);
              },
            },
          }
        : {}),
      clock,
      ids,
      intentLifetimeMs: 600_000,
    });
    const f = runtimeToolFixture();
    return new ProductionRuntimeTools({
      ...f.options,
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      assertRunActive: async () => undefined,
      mailSend: new ProductionMailSend(
        () => ({
          async senderAccount() {
            return { kind: "account", email: "andy@gmail.com", isDefault: true };
          },
          async sendMail(mail) {
            sent.push(mail);
            return typeof outcome === "function" ? outcome() : outcome;
          },
        }),
        withFiles
          ? productionMailAttachmentFiles({
              ownerId: OWNER_ID,
              agentId: AGENT_ID,
              artifacts: repository.threadArtifacts(),
              payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
              protector,
              trialFile: async (_runId, name) => trialFiles?.[name] ?? null,
            })
          : undefined,
        async () => ownerAddresses,
      ),
      messageOptions: {
        offer: async () => ({}),
        recordProposalOutcome: async () => ({}),
      },
      connectAsks: new ProductionConnectAsks({
        wanted: async () => asking.wanted,
        devices: async () => [{ access: asking.drawsTheCard ? [] : null }],
        locale: async () => "zh-CN",
        gmailStatus: async () => "needs_reconnect",
      }),
      ownerScope,
      ledger: repository.actionLedger(),
      externalContent,
      toolActions: registry,
      clock,
    });
  };
  let tools = build();
  const offered = await tools.listAuthorized(RUN_ID);
  const restart = async () => {
    tools = build();
    await tools.listAuthorized(RUN_ID);
  };
  const ledger = repository.actionLedger();
  const entries = () => ledger.list({ ...scope, limit: 50 });
  const withdraw = async (id: string) => ledger.withdraw({ ...scope, id, at: clock.now() });
  const call = (toolCallId: string, args: RuntimeToolInvocation["arguments"]) =>
    ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef: MAIL_SEND_CAPABILITY_REF,
      arguments: args,
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
    }) satisfies RuntimeToolInvocation;
  const inThread = (invocation: RuntimeToolInvocation): RuntimeToolInvocation => ({
    ...invocation,
    context: {
      threadId: "thread-capability-invocation",
      modelRef: "model:test",
      executionLease: {
        deploymentId: SERVICE_START.deploymentId,
        authorityEpoch: SERVICE_START.authorityEpoch,
        fencingToken: SERVICE_START.fencingToken,
      },
      continuationRef: null,
    } as never,
  });
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const answer = async (pending: GovernedApprovalRequest | undefined, approved: boolean) => {
    if (!pending) throw new Error("approval expected");
    const intent = pending.intentSnapshot as GovernedActionIntent;
    const response = approved
      ? {
          decision: "approved" as const,
          recentAuthenticationRef: null,
          grant: new GrantService({ store, clock, ids }).create({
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
          }),
        }
      : { decision: "denied" as const };
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response,
    });
  };
  return {
    sent,
    asking,
    addFile,
    inThread,
    get tools() {
      return tools;
    },
    restart,
    offered,
    call,
    approvals,
    allowances,
    answer,
    advance,
    entries,
    withdraw,
    clock,
    heldThreads,
    externalContent,
  };
}

const parsed = (result: { readonly modelContent: string }) =>
  JSON.parse(result.modelContent) as Record<string, unknown>;

const letter = {
  to: ["tanaka@example.com"],
  subject: "見積もりの件",
  body: "田中様\n\n来週お送りします。",
};

it("[MAIL-1] offers mail_send, shows the whole letter on an approval card, sends nothing before a yes, and sends exactly once after it", async () => {
  const s = await setup();
  expect(s.offered.some(({ name }) => name === "mail_send")).toBe(true);
  const send = s.call("call:send", letter);
  const waiting = await s.tools.execute(send);
  expect(waiting.outcome).toBe("awaiting_approval");
  expect(s.sent).toEqual([]);
  const [pending] = await s.approvals();
  expect(pending).toMatchObject({
    status: "pending",
    display: { displayTitle: "发邮件给 tanaka@example.com" },
  });
  expect(pending?.display?.bodyPreview).toContain("tanaka@example.com");
  expect(pending?.display?.bodyPreview).toContain("見積もりの件");
  expect(pending?.display?.bodyPreview).toContain("来週お送りします。");
  expect((pending?.intentSnapshot as GovernedActionIntent).targets).toEqual(
    expect.arrayContaining([{ type: "mail-recipient", ref: "tanaka@example.com" }]),
  );
  await s.answer(pending, true);
  s.advance(1_000);
  const done = await s.tools.execute(send);
  expect(done.outcome).toBe("succeeded");
  expect(parsed(done)).toMatchObject({ status: "sent", messageId: "m-1", threadId: "t-1" });
  expect(await s.tools.execute(send)).toEqual(done);
  expect(s.sent).toEqual([{ ...letter, cc: [], threadId: null }]);
});

it("[I-261223-74o2] sends no approval card for a letter while there are untold results, and shows the card once they are told", async () => {
  const s = await setup();
  const held = await s.tools.execute(s.call("call:untold", letter), { tellFirst: true });
  expect(held).toMatchObject({ outcome: "failed", errorCode: RESULTS_NOT_TOLD });
  expect(await s.approvals()).toEqual([]);
  expect(s.sent).toEqual([]);
  const told = await s.tools.execute(s.call("call:told", letter));
  expect(told.outcome).toBe("awaiting_approval");
  expect(await s.approvals()).toHaveLength(1);
  expect(s.sent).toEqual([]);
});

it("[MAIL-2][reverse] a no from the owner sends nothing, and bad input never reaches the approval card or Gmail", async () => {
  const s = await setup();
  const send = s.call("call:no", letter);
  expect((await s.tools.execute(send)).outcome).toBe("awaiting_approval");
  const [pending] = await s.approvals();
  await s.answer(pending, false);
  s.advance(1_000);
  expect((await s.tools.execute(send)).outcome).not.toBe("succeeded");
  const before = (await s.approvals()).length;
  const failures = await Promise.all(
    [
      { ...letter, to: ["not-an-address"] },
      { ...letter, to: [] },
      { ...letter, subject: "a\r\nBcc: x@example.com" },
      { ...letter, body: "" },
      { ...letter, extra: true },
    ].map((args, index) => s.tools.execute(s.call(`call:bad:${index}`, args))),
  );
  expect(failures.map((result) => [result.outcome, result.errorCode])).toEqual(
    failures.map(() => ["failed", "MAIL_SEND_INPUT_INVALID"]),
  );
  expect((await s.approvals()).length).toBe(before);
  expect(s.sent).toEqual([]);
});

const needsPermission = { kind: "needs_permission" } as const;

it("[ADR-0449] a read-only Gmail grant brings up the connect card, and the letter goes out by itself once it is connected", async () => {
  let granted = false;
  const s = await setup(() =>
    granted
      ? { kind: "sent", messageId: "m-1", threadId: "t-1", account: "andy@gmail.com" }
      : needsPermission,
  );
  const { send } = await approvedSend(s, "call:scope");
  expect((await s.tools.execute(send)).outcome).toBe("awaiting_approval");
  const card = (await s.approvals()).find(({ status }) => status === "pending");
  expect(card?.display).toMatchObject({
    displayTitle: "要你允许用 Gmail 发信",
    bodyPreview: "用来发：给 tanaka@example.com 的信“見積もりの件”。登录在 Google 自己的页面上做。",
    accessAsk: { access: "mail:gmail.send", deviceId: null },
    card: { confirm: "连接 Gmail", decline: "先不给" },
  });
  expect(card?.answerGoesTo).toBeUndefined();
  granted = true;
  await s.answer(card, true);
  s.advance(1_000);
  const done = await s.tools.execute(send);
  expect(parsed(done)).toMatchObject({ status: "sent", messageId: "m-1" });
  expect((await s.approvals()).filter(({ status }) => status === "pending")).toEqual([]);
});

it("[ADR-0449] tapping connect without getting connected is told as it is, and a no is asked only once in that round", async () => {
  const s = await setup(needsPermission);
  const { send } = await approvedSend(s, "call:still");
  expect((await s.tools.execute(send)).outcome).toBe("awaiting_approval");
  const pending = async () => (await s.approvals()).find(({ status }) => status === "pending");
  await s.answer(await pending(), true);
  s.advance(1_000);
  expect(parsed(await s.tools.execute(send))).toEqual({
    status: "needs_permission",
    note: expect.stringContaining("用户点过连接"),
  });
  const again = (await approvedSend(s, "call:no")).send;
  expect((await s.tools.execute(again)).outcome).toBe("awaiting_approval");
  await s.answer(await pending(), false);
  s.advance(1_000);
  const declined = {
    status: "needs_permission",
    note: expect.stringContaining("用户现在不连接“Gmail”"),
  };
  expect(parsed(await s.tools.execute(again))).toEqual(declined);
  const third = (await approvedSend(s, "call:third")).send;
  expect(parsed(await s.tools.execute(third))).toEqual(declined);
  expect(await pending()).toBeUndefined();
});

it("[ADR-0449][reverse] his own idea and an app that cannot draw the card bring up no connect card", async () => {
  for (const [asking, said] of [
    [{ wanted: false, drawsTheCard: true }, "这件事是你自己想到的"],
    [{ wanted: true, drawsTheCard: false }, "请用户更新 App"],
  ] as const) {
    const s = await setup(needsPermission);
    Object.assign(s.asking, asking);
    const { send } = await approvedSend(s, "call:quiet");
    expect(parsed(await s.tools.execute(send))).toEqual({
      status: "needs_permission",
      note: expect.stringContaining(said),
    });
    expect((await s.approvals()).filter(({ status }) => status === "pending")).toEqual([]);
  }
});

async function approvedSend(s: Awaited<ReturnType<typeof setup>>, toolCallId: string) {
  const send = s.call(toolCallId, letter);
  expect((await s.tools.execute(send)).outcome).toBe("awaiting_approval");
  const pending = (await s.approvals()).find(({ status }) => status === "pending");
  await s.answer(pending, true);
  s.advance(1_000);
  return { send, intentId: pending?.intentId ?? "" };
}

it("[ADR-0322] a letter waits the owner's hold seconds after the yes and then goes out exactly once", async () => {
  const seen: number[] = [];
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  s = await setup(undefined, {
    seconds: 10,
    whileWaiting: async () => {
      seen.push(s?.sent.length ?? -1);
    },
  });
  const { send } = await approvedSend(s, "call:held");
  const done = await s.tools.execute(send);
  expect(done.outcome).toBe("succeeded");
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every((count) => count === 0)).toBe(true);
  expect(s.sent).toHaveLength(1);
  const [entry] = await s.entries();
  expect(entry).toMatchObject({ state: "done", undo: "none" });
  expect(Date.parse(entry?.holdUntil ?? "") - Date.parse(entry?.startedAt ?? "")).toBe(10_000);
  expect(s.heldThreads).toEqual([entry?.threadId]);
  expect(await s.tools.execute(send)).toEqual(done);
  expect(s.sent).toHaveLength(1);
});

it("[ADR-0322] taking a letter back inside the hold window means Gmail never sees it, and it cannot be taken back once sent", async () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  let intentId = "";
  s = await setup(undefined, {
    seconds: 10,
    whileWaiting: async (waited) => {
      if (waited >= 3_000 && s) await s.withdraw(intentId);
    },
  });
  const prepared = await approvedSend(s, "call:withdrawn");
  intentId = prepared.intentId;
  const result = await s.tools.execute(prepared.send);
  expect(result.outcome).not.toBe("succeeded");
  expect(s.sent).toEqual([]);
  expect(await s.entries()).toMatchObject([{ state: "not_done", errorCode: "OWNER_WITHDREW" }]);
  expect(await s.tools.execute(prepared.send)).toEqual(result);
  expect(s.sent).toEqual([]);

  const late = await setup(undefined, { seconds: 10 });
  const sentLetter = await approvedSend(late, "call:too-late");
  expect((await late.tools.execute(sentLetter.send)).outcome).toBe("succeeded");
  expect(await late.withdraw(sentLetter.intentId)).toMatchObject({ state: "done" });
  expect(late.sent).toHaveLength(1);
});

it("[ADR-0322] a restart in the middle of the hold window still sends at the end of the window, once", async () => {
  let crash = true;
  let stopped: () => void = () => undefined;
  const halted = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  const s = await setup(undefined, {
    seconds: 10,
    whileWaiting: async (waited) => {
      if (crash && waited >= 4_000) {
        stopped();
        await new Promise(() => undefined);
      }
    },
  });
  const { send } = await approvedSend(s, "call:restart");
  void s.tools.execute(send);
  await halted;
  expect(s.sent).toEqual([]);
  crash = false;
  await s.restart();
  const [held] = await s.entries();
  expect(held).toMatchObject({ state: "started" });
  const done = await s.tools.execute(send);
  expect(done).toMatchObject({ outcome: "succeeded" });
  expect(s.sent).toHaveLength(1);
  expect(Date.parse(s.clock.now())).toBeGreaterThanOrEqual(Date.parse(held?.holdUntil ?? ""));
});

it("[ADR-0322] REVERSE: with the hold set to 0 the letter goes out right after the yes, with no waiting", async () => {
  let slept = 0;
  const s = await setup(undefined, {
    seconds: 0,
    whileWaiting: async () => {
      slept += 1;
    },
  });
  const { send } = await approvedSend(s, "call:no-hold");
  expect((await s.tools.execute(send)).outcome).toBe("succeeded");
  expect(slept).toBe(0);
  expect(await s.entries()).toMatchObject([{ state: "done", holdUntil: null }]);
  expect(s.heldThreads).toEqual([]);
});

it("[ADR-0285] with the hold set to 0, a letter that goes out on a standing yes still waits a few seconds and can be taken back", async () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  let takeBack = false;
  s = await setup(undefined, {
    seconds: 0,
    whileWaiting: async () => {
      if (!takeBack || !s) return;
      const held = (await s.entries()).find(({ state }) => state === "started");
      if (held) await s.withdraw(held.id);
    },
  });
  const { send } = await approvedSend(s, "call:asked");
  const [approved] = await s.approvals();
  await s.allowances.set({
    approvalRequestId: approved?.id ?? "",
    allowFor: "always",
    days: null,
  });
  expect((await s.tools.execute(send)).outcome).toBe("succeeded");
  s.advance(1_000);
  expect((await s.tools.execute(s.call("call:standing", letter))).outcome).toBe("succeeded");
  const standing = (await s.entries()).find(({ toolCallId }) => toolCallId === "call:standing");
  expect(standing).toMatchObject({ state: "done", basis: "allowance" });
  expect(Date.parse(standing?.holdUntil ?? "") - Date.parse(standing?.startedAt ?? "")).toBe(
    ACTION_HOLD_UNASKED_MINIMUM_SECONDS * 1_000,
  );
  takeBack = true;
  s.advance(1_000);
  expect((await s.tools.execute(s.call("call:taken-back", letter))).outcome).not.toBe("succeeded");
  expect(s.sent).toHaveLength(2);
});

const MINE = ["andy@gmail.com", "andy@work.example"];
const toMyself = { ...letter, to: ["Andy@Gmail.com"], cc: ["andy@work.example"] };

it("[ADR-0382] a letter that only goes to the owner's own mailboxes goes out without a card, and says why in what was done", async () => {
  const s = await setup(undefined, undefined, false, MINE);
  await s.externalContent.mark(RUN_ID, "browser_page");
  expect((await s.tools.execute(s.call("call:mine", toMyself))).outcome).toBe("succeeded");
  expect(s.sent).toEqual([{ ...toMyself, threadId: null }]);
  expect(await s.entries()).toMatchObject([
    { state: "done", basis: "rule", basisRef: "action_preauthorize_mail_to_owner" },
  ]);
});

it("[ADR-0382] Himawari is told that a letter only to the owner goes out without a card, and that outside mail still asks", async () => {
  const s = await setup(undefined, undefined, false, MINE);
  const told = JSON.stringify(s.offered.find(({ name }) => name === "mail_send"));
  expect(told).toContain("收件人和抄送全是用户自己连上的邮箱时不出卡");
  expect(told).toContain("外面的事叫醒的那一轮除外");
});

it.each([
  ["a stranger in copy", { ...toMyself, cc: ["andy@work.example", "tanaka@example.com"] }, MINE],
  ["a look-alike address", { ...letter, to: ["andy@gmail.com.example"] }, MINE],
  ["no mailbox known to be the owner's", toMyself, []],
])("[ADR-0382] REVERSE: %s still asks first", async (_name, args, mine) => {
  const s = await setup(undefined, undefined, false, mine);
  expect((await s.tools.execute(s.call("call:others", args))).outcome).toBe("awaiting_approval");
  expect(s.sent).toEqual([]);
});

it("[ADR-0382] a letter to the owner that goes out without a card can be taken back for a few seconds", async () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  s = await setup(
    undefined,
    {
      seconds: 0,
      whileWaiting: async () => {
        const held = (await s?.entries())?.find(({ state }) => state === "started");
        if (held) await s?.withdraw(held.id);
      },
    },
    false,
    MINE,
  );
  expect((await s.tools.execute(s.call("call:back", toMyself))).outcome).not.toBe("succeeded");
  expect(await s.entries()).toMatchObject([{ state: "not_done", basis: "rule" }]);
  expect(s.sent).toEqual([]);
});

it("[ADR-0322] REVERSE: a restart after the hold window ended does not send again, and the entry says the result is unknown", async () => {
  let crash = true;
  let stopped: () => void = () => undefined;
  const halted = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  const s = await setup(undefined, {
    seconds: 10,
    whileWaiting: async (waited) => {
      if (crash && waited >= 10_000) {
        stopped();
        await new Promise(() => undefined);
      }
    },
  });
  const { send } = await approvedSend(s, "call:restart-late");
  void s.tools.execute(send);
  await halted;
  crash = false;
  await s.restart();
  expect((await s.tools.execute(send)).outcome).not.toBe("succeeded");
  expect(s.sent).toEqual([]);
  expect(await s.entries()).toMatchObject([{ state: "unknown" }]);
});

it("[MAIL-ATT-1] a file from the conversation goes on the approval card with its name and size, and reaches Gmail as the same bytes only after the yes", async () => {
  const s = await setup(undefined, undefined, true);
  const bytes = new Uint8Array(2048).map((_, index) => index % 251);
  await s.addFile("report/見積書.pdf", bytes);
  const longBody = `田中様\n${"来週お送りします。".repeat(600)}`;
  const send = s.inThread(
    s.call("call:att", {
      ...letter,
      body: longBody,
      attachments: ["report/見積書.pdf"],
    }),
  );
  const waiting = await s.tools.execute(send);
  expect(waiting.outcome).toBe("awaiting_approval");
  expect(s.sent).toEqual([]);
  const [pending] = await s.approvals();
  const shown = pending?.display?.bodyPreview ?? "";
  expect(shown).toContain("附件：見積書.pdf（2 KB）");
  expect(shown).toContain(longBody);
  await s.answer(pending, true);
  s.advance(1_000);
  const done = await s.tools.execute(send);
  expect(done.outcome).toBe("succeeded");
  expect(parsed(done)).toMatchObject({ status: "sent", attachments: ["見積書.pdf"] });
  expect(s.sent).toHaveLength(1);
  const [file] = s.sent[0]?.attachments ?? [];
  expect(file?.name).toBe("見積書.pdf");
  expect(file?.mediaType).toBe("application/pdf");
  expect(Buffer.from(file?.bytes ?? []).equals(Buffer.from(bytes))).toBe(true);
  expect(s.sent[0]?.body).toBe(longBody);
});

it.each([
  ["the full path a command prints", "/home/himawari/workspace/report/見積書.pdf"],
  ["a path that starts here", "./report/見積書.pdf"],
])("[MAIL-ATT-3] %s finds the same file", async (_name, given) => {
  const s = await setup(undefined, undefined, true);
  await s.addFile("report/見積書.pdf", new Uint8Array(2048));
  const waiting = await s.tools.execute(
    s.inThread(s.call("call:att:path", { ...letter, attachments: [given] })),
  );
  expect(waiting.outcome).toBe("awaiting_approval");
  const [pending] = await s.approvals();
  expect(pending?.display?.bodyPreview).toContain("附件：見積書.pdf（2 KB）");
});

it("[MAIL-ATT-4] a file a helper thread made can be attached", async () => {
  const s = await setup(undefined, undefined, true);
  await s.addFile("旅行.pdf", new Uint8Array(4096), "application/pdf", false, "thread-helper");
  const waiting = await s.tools.execute(
    s.inThread(s.call("call:att:helper", { ...letter, attachments: ["旅行.pdf"] })),
  );
  expect(waiting.outcome).toBe("awaiting_approval");
  const [pending] = await s.approvals();
  expect(pending?.display?.bodyPreview).toContain("附件：旅行.pdf（4 KB）");
});

it("[MAIL-ATT-5] in a trial run the file it just wrote is found", async () => {
  const s = await setup(undefined, undefined, true, [], { "表.csv": new Uint8Array(1024) });
  const waiting = await s.tools.execute(
    s.inThread(
      s.call("call:att:trial", {
        ...letter,
        attachments: ["/home/himawari/workspace/表.csv"],
      }),
    ),
  );
  expect(waiting.outcome).toBe("awaiting_approval");
  const [pending] = await s.approvals();
  expect(pending?.display?.bodyPreview).toContain("附件：表.csv（1 KB）");
});

it.each([
  ["a part of the name", "書.pdf"],
  ["a path that leaves the workspace", "../workspace/../見積書.pdf"],
  ["a file another thread deleted", "gone.pdf"],
])("[MAIL-ATT-6][reverse] %s is not found", async (_name, given) => {
  const s = await setup(undefined, undefined, true);
  await s.addFile("見積書.pdf", new Uint8Array(10));
  await s.addFile("gone.pdf", new Uint8Array(10), "application/pdf", true, "thread-helper");
  const missing = await s.tools.execute(
    s.inThread(s.call("call:att:not", { ...letter, attachments: [given] })),
  );
  expect(parsed(missing)).toEqual({ status: "attachment_not_found", paths: [given] });
});

it("[MAIL-ATT-2][reverse] a file that is not in this conversation, was deleted, or is too big never reaches the approval card or Gmail", async () => {
  const s = await setup(undefined, undefined, true);
  await s.addFile("gone.pdf", new Uint8Array(10), "application/pdf", true);
  await s.addFile("big.zip", new Uint8Array(4 * 1024 * 1024), "application/zip");
  const before = (await s.approvals()).length;
  const missing = await s.tools.execute(
    s.inThread(s.call("call:att:missing", { ...letter, attachments: ["nowhere.pdf", "gone.pdf"] })),
  );
  expect(parsed(missing)).toEqual({
    status: "attachment_not_found",
    paths: ["nowhere.pdf", "gone.pdf"],
  });
  const big = await s.tools.execute(
    s.inThread(s.call("call:att:big", { ...letter, attachments: ["big.zip"] })),
  );
  expect(parsed(big)).toEqual({ status: "attachment_too_large", maximumBytes: 3 * 1024 * 1024 });
  const invalid = await s.tools.execute(
    s.inThread(
      s.call("call:att:invalid", {
        ...letter,
        attachments: Array.from({ length: 6 }, (_, i) => `f${i}`),
      }),
    ),
  );
  expect(invalid.errorCode).toBe("MAIL_SEND_INPUT_INVALID");
  expect((await s.approvals()).length).toBe(before);
  expect(s.sent).toEqual([]);
});

it("[MAIL-ATT-3][reverse] without the attachment parameter the letter goes out exactly as before", async () => {
  const s = await setup(undefined, undefined, true);
  const { send } = await approvedSend(s, "call:att:none");
  expect((await s.tools.execute(send)).outcome).toBe("succeeded");
  expect(s.sent).toEqual([{ ...letter, cc: [], threadId: null }]);
});
