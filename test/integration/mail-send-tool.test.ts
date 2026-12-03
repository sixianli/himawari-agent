import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type ProactiveMailOutgoing,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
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
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function setup(
  outcome: MailSendOutcome = {
    kind: "sent",
    messageId: "m-1",
    threadId: "t-1",
    account: "andy@gmail.com",
  },
) {
  const sent: ProactiveMailOutgoing[] = [];
  const launches: string[] = [];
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
  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:app-action:${++sequence}` };
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const ownerScope = new OwnerScopeAuthorization({
    externalContent,
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source,
    installedCapabilities: { inspect: async () => undefined },
    registry,
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const f = runtimeToolFixture();
  const tools = new ProductionRuntimeTools({
    ...f.options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    mailSend: new ProductionMailSend(() => ({
      async senderAccount() {
        return { kind: "account", email: "andy@gmail.com", isDefault: true };
      },
      async sendMail(mail) {
        sent.push(mail);
        return outcome;
      },
    })),
    messageOptions: {
      offer: async () => ({}),
      recordProposalOutcome: async () => ({}),
      offerLaunch: async (_call, launch) => {
        launches.push(launch);
        return true;
      },
    },
    ownerScope,
    externalContent,
    toolActions: registry,
    clock,
  });
  const offered = await tools.listAuthorized(RUN_ID, []);
  const call = (toolCallId: string, args: RuntimeToolInvocation["arguments"]) =>
    ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef: MAIL_SEND_CAPABILITY_REF,
      capabilityHandleRef: null,
      arguments: args,
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
    }) satisfies RuntimeToolInvocation;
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
  return { sent, tools, offered, call, approvals, answer, advance, launches };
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

it("[MAIL-3] a read-only Gmail grant comes back as needs_permission after the yes, so Himawari can tell the owner to reconnect", async () => {
  const s = await setup({ kind: "needs_permission" });
  const send = s.call("call:scope", letter);
  expect((await s.tools.execute(send)).outcome).toBe("awaiting_approval");
  await s.answer((await s.approvals())[0], true);
  s.advance(1_000);
  const done = await s.tools.execute(send);
  expect(done.outcome).toBe("succeeded");
  expect(parsed(done)).toEqual({ status: "needs_permission", authorizeButtonShown: true });
  expect(s.launches).toEqual(["connect_gmail"]);
});
