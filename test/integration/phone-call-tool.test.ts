import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  ownerLocalTimestamp,
  PhoneCallDesk,
  PhoneCallPaperStore,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { phoneNumberCheck, phoneNumberIsIn } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import {
  PHONE_CALL_PLACE_CAPABILITY_REF,
  PHONE_CALL_STOP_CAPABILITY_REF,
  ProductionPhoneCallTool,
} from "../../apps/agent-service/src/production-phone-call-tool.js";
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
import { newProtector } from "./data-export-fixture.ts";

const THREAD_ID = "thread-capability-invocation";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const HOUR = 3_600_000;
const CALL_AT = new Date(Math.ceil((Date.parse(T1) + HOUR) / HOUR) * HOUR).toISOString();

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const asked = {
  shop: "鮨みなと",
  number: "03-3541-1151",
  number_page: "https://sushi.example/access",
  purpose: "订周六晚上，两位",
  errand: "土曜日の夜、2名の席を予約する",
  opening_request: "土曜日の19時から2名で予約できますでしょうか。",
  opening_request_meaning: "周六 19 点，两位，能订吗？",
  may_agree_to: null,
  on_behalf_of: "林",
  booking_name: "ハヤシ",
  call_at: ownerLocalTimestamp(CALL_AT, "Asia/Tokyo").slice(0, 16),
  call_at_reason: "没到饭点",
};

async function setup() {
  const resource = await openRepository();
  const { repository, stateRoot } = resource;
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, ?, 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, THREAD_ID, T1, RUN_ID);
  database.close();
  let now = T1;
  const clock = { now: () => now };
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:phone:${++sequence}` };
  const failures: unknown[] = [];
  const desk = new PhoneCallDesk({
    scope,
    store: repository.phoneCalls(),
    papers: new PhoneCallPaperStore({
      scope,
      payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
      protector: newProtector(),
      newId: () => ids.next("paper"),
    }),
    clock,
    newId: () => ids.next("call"),
    checkNumber: phoneNumberCheck({
      country: "JP",
      rates: { FIXED_LINE: { yenHundredths: 1_056, everySeconds: 180 } },
    }),
    month: () => ({
      from: new Date(Date.parse(T1) - 24 * HOUR).toISOString(),
      to: new Date(Date.parse(T1) + 24 * HOUR).toISOString(),
    }),
    limits: { mostYenAMonth: 1_500, mostMinutesACall: 6, lateByMostMinutes: 20 },
    call: () => {
      throw new Error("NOT_EXPECTED_TO_RING");
    },
    tell: async () => true,
    onFailure: (error) => failures.push(error),
  });
  closers.push(async () => {
    await desk.close();
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  });
  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const authority = () => SERVICE_AUTHORITY.lease;
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority,
    clock,
  });
  const ledger = repository.actionLedger();
  const tools = new ProductionRuntimeTools({
    ...runtimeToolFixture().options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    phoneCalls: new ProductionPhoneCallTool({
      desk,
      pageText: async () => "ご予約は電話で TEL：03-3541-1151",
      numberIsIn: phoneNumberIsIn,
      shownNumber: () => asked.number,
      callbackNumber: "050-0000-0000",
      shopTimeZone: "Asia/Tokyo",
      askForMinutes: 60,
      now: clock.now,
    }),
    ownerScope: new OwnerScopeAuthorization({
      externalContent,
      configuration: scope,
      store,
      audit: repository.auditLedger(),
      state: repository,
      authority,
      source,
      registry,
      ledger,
      clock,
      ids,
      intentLifetimeMs: 600_000,
    }),
    ledger,
    externalContent,
    toolActions: registry,
    clock,
  });
  const offered = await tools.listAuthorized(RUN_ID);
  const call = (
    toolCallId: string,
    capabilityRef: string,
    args: RuntimeToolInvocation["arguments"],
  ) =>
    ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef,
      arguments: args,
      dataClassification: "private",
      executionDeadlineAt: new Date(Date.parse(T1) + 600_000).toISOString(),
      context: {
        threadId: THREAD_ID,
        modelRef: "model:test",
        executionLease: {
          deploymentId: SERVICE_AUTHORITY.product.deploymentId,
          authorityEpoch: SERVICE_AUTHORITY.product.authorityEpoch,
          fencingToken: SERVICE_AUTHORITY.product.fencingToken,
        },
        continuationRef: null,
      } as never,
    }) satisfies RuntimeToolInvocation;
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const answer = async (yes: boolean) => {
    const pending = (await approvals()).find(({ status }) => status === "pending");
    if (!pending) throw new Error("NO_CARD");
    const intent = pending.intentSnapshot as GovernedActionIntent;
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response: yes
        ? {
            decision: "approved",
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
        : { decision: "denied" },
    });
    now = new Date(Date.parse(now) + 1_000).toISOString();
  };
  return {
    tools,
    desk,
    offered,
    approvals,
    answer,
    ledger,
    failures,
    place: (toolCallId: string, args: RuntimeToolInvocation["arguments"] = asked) =>
      tools.execute(call(toolCallId, PHONE_CALL_PLACE_CAPABILITY_REF, args)),
    stop: (id: string) =>
      tools.execute(call("call:stop", PHONE_CALL_STOP_CAPABILITY_REF, { call_id: id })),
    nextCallAt: () => repository.phoneCalls().nextCallAt(scope),
  };
}

const parsed = (result: { readonly modelContent: string }) =>
  JSON.parse(result.modelContent) as Record<string, unknown>;

describe("[ADR-0402] a phone call goes through the owner's approval", () => {
  it("puts the phone among what the main conversation can do only where the phone is set up", async () => {
    const named = async (tools: ProductionRuntimeTools) =>
      (await tools.mainConversationTools())
        .map(({ name }) => name)
        .filter((name) => name.startsWith("phone_call_"));
    expect(await named((await setup()).tools)).toEqual(["phone_call_place", "phone_call_stop"]);
    expect(await named(new ProductionRuntimeTools(runtimeToolFixture().options))).toEqual([]);
  });

  it("queues nothing before a yes, queues once after it, and can be stopped without asking", async () => {
    const s = await setup();
    expect(s.offered.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["phone_call_place", "phone_call_stop"]),
    );
    expect((await s.place("call:1")).outcome).toBe("awaiting_approval");
    expect(await s.nextCallAt()).toBeNull();
    const [card] = await s.approvals();
    expect(card?.display?.displayTitle).toBe("打电话给鮨みなと");
    expect(card?.display?.bodyPreview).toContain("お電話しているAIの電話係です");
    expect(card?.display?.card).toMatchObject({ confirm: "打过去", decline: "不打", warnings: [] });
    const callId = String(card?.display?.phoneCallId);
    const drafted = await s.desk.card(callId);
    if (!drafted) throw new Error("NO_CARD");
    await s.desk.changeCard(drafted, {
      ...drafted.draft,
      plan: { ...drafted.draft.plan, triesAllowed: 1 },
    });
    expect((card?.intentSnapshot as GovernedActionIntent).targets).toEqual(
      expect.arrayContaining([{ type: "phone-number", ref: "+81335411151" }]),
    );
    await s.answer(true);
    const placed = await s.place("call:1");
    expect(placed.outcome).toBe("succeeded");
    expect(parsed(placed)).toMatchObject({ call_id: callId, changed_by_owner: { tries: 1 } });
    expect(await s.desk.file(callId)).toMatchObject({ papers: { plan: { triesAllowed: 1 } } });
    expect(await s.place("call:1")).toEqual(placed);
    expect(await s.nextCallAt()).toBe(CALL_AT);
    expect(await s.ledger.list({ ...scope, limit: 5 })).toMatchObject([
      { state: "done", undo: "none" },
    ]);
    const stopped = await s.stop(String(parsed(placed)["call_id"]));
    expect(parsed(stopped)).toEqual({ status: "stopped" });
    expect((await s.approvals()).filter(({ status }) => status === "pending")).toEqual([]);
    expect(await s.nextCallAt()).toBeNull();
    expect(s.failures).toEqual([]);
  });

  it("queues nothing after a no, and bad input never reaches the card", async () => {
    const s = await setup();
    await s.place("call:no");
    await s.answer(false);
    expect((await s.place("call:no")).outcome).not.toBe("succeeded");
    expect(await s.place("call:bad", { ...asked, booking_name: " " })).toMatchObject({
      outcome: "failed",
      errorCode: "PHONE_CALL_INPUT_INVALID",
    });
    expect(await s.approvals()).toHaveLength(1);
    expect(await s.nextCallAt()).toBeNull();
  });
});
