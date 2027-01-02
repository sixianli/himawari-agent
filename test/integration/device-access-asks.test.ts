import path from "node:path";
import {
  type ApprovalRequest,
  ApprovalService,
  DEVICE_ACTION_RECORD_STATES,
  fixedTimeZone,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  PERCEPTION_CONFIGURATION_DEFAULTS,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  renderPrompt,
  TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF,
  TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_DENIED,
  TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_UNASKED,
  TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_POLICY,
  TOOL_RESULT_DEVICE_ACTION_WAITING_ACCESS,
  TOOL_RESULT_FILES_FOLDER_GONE,
  TOOL_RESULT_FILES_NO_FOLDER,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import { ProductionApprovalAnswers } from "../../apps/agent-service/src/production-approval-answers.js";
import { ProductionApprovalBoard } from "../../apps/agent-service/src/production-approval-board.js";
import { ProductionApprovalWithdraw } from "../../apps/agent-service/src/production-approval-withdraw.js";
import { productionDeviceAccessAsks } from "../../apps/agent-service/src/production-device-access-asks.js";
import { productionDeviceActionAuthorization } from "../../apps/agent-service/src/production-device-action-authorization.js";
import {
  DEVICE_LATE_READ_EVENT_KIND,
  DEVICE_LATE_READ_UNASKED_EVENT_KIND,
  ProductionDeviceLateReads,
} from "../../apps/agent-service/src/production-device-late-reads.js";
import { ProductionPerceptionTools } from "../../apps/agent-service/src/production-perception-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import {
  agentId,
  type Harness,
  harness,
  ownerId,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  revokeDevice,
} from "../fixtures/device-api-harness.js";
import { addRun, devicePost, perceptionScope } from "../fixtures/perception-test-client.js";

afterEach(removeDeviceHarnessDirectories);

const words = (zh: string, en: string, ja: string) => ({ "zh-CN": zh, en, ja });
const CALENDAR = {
  id: "calendar",
  name: words("日历", "Calendar", "カレンダー"),
  ask: words("想看一下你的日历", "Wants to see your calendar", "カレンダーを見たいです"),
};
const FILES = {
  id: "files",
  name: words("文件夹", "Folder", "フォルダ"),
  ask: words("选一个文件夹", "Choose a folder", "フォルダを選ぶ"),
};
const REPORTED = [
  { id: CALENDAR.id, name: CALENDAR.name, state: "not_asked" },
  { id: FILES.id, name: FILES.name, state: "denied" },
];
const DAY = { from: "2026-11-13T00:00", to: "2026-11-14T00:00" };
const TODAY = { action: "calendar.read", arguments: DAY };
const TOMORROW = {
  action: "calendar.read",
  arguments: { from: "2026-11-14T00:00", to: "2026-11-15T00:00" },
};
const EVENTS = { done: { events: [] } };

const PHONE_LOOK = "phone_apps.look_up";
const HEALTH_DAY = { ...DAY, each: "day" };

const MAIN = "main";

async function round(
  h: Harness,
  runId: string,
  sourceType: "user_message" | "schedule" = "user_message",
) {
  await addRun(h, runId, sourceType);
  const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
  const now = h.clock.now();
  try {
    database
      .prepare(
        `INSERT OR IGNORE INTO threads
           (id, owner_id, agent_id, revision, status, created_at, updated_at)
         VALUES (?, ?, ?, 0, 'open', ?, ?)`,
      )
      .run(MAIN, ownerId, agentId, now, now);
    database.prepare("UPDATE triggers SET thread_id = ? WHERE source_id = ?").run(MAIN, runId);
    database.prepare("UPDATE runs SET thread_id = ? WHERE id = ?").run(MAIN, runId);
    if (sourceType === "user_message")
      database
        .prepare(
          `INSERT INTO thread_messages
             (id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
              classification, committed_at, run_id, message_status)
           VALUES (?, ?, ?, ?, 0, 1, 'owner', 'payload', 'private', ?, ?, 'committed')`,
        )
        .run(runId, ownerId, agentId, MAIN, now, runId);
  } finally {
    database.close();
  }
}

async function owner(
  options: { access?: unknown; locale?: "zh-CN" | "en"; answersOwner?: boolean } = {},
) {
  const h = await harness();
  const { repository, clock } = h;
  h.perceptionConfiguration.current = {
    ...PERCEPTION_CONFIGURATION_DEFAULTS,
    actionWaitSeconds: 0,
    actionReconnectSeconds: 0,
  };
  const client = await pairAndConfirm(h);
  const supported = await devicePost(h, client, "actions/supported", {
    actions: [
      "access.ask",
      "calendar.read",
      "calendar.create",
      "files.find",
      "health.read",
      PHONE_LOOK,
    ],
    ...("access" in options ? {} : { access: REPORTED }),
  });
  expect(supported.status, JSON.stringify(supported.body)).toBe(200);
  const store = repository.authorizationStore();
  let sequence = 0;
  const ids = { next: (scope: string) => `${scope}:access:${++sequence}` };
  const configuration = { ownerId, agentId };
  const registry = productionToolActionRegistry();
  const ownerScope = new OwnerScopeAuthorization({
    externalContent: h.externalContent,
    allowances: new OwnerAllowances({ configuration, state: repository, store, clock }),
    configuration,
    store,
    audit: repository.auditLedger(),
    state: repository,
    source: repository.runExecutionSource(ownerId, agentId),
    registry,
    ledger: repository.actionLedger(),
    clock,
    ids,
    intentLifetimeMs: 600_000,
  } as never);
  const sent: { sourceKind: string; summary: string; externalContent: boolean }[] = [];
  const inbox = {
    submit: async (event: (typeof sent)[number]) => {
      sent.push(event);
      return { accepted: true };
    },
  } as never;
  const lateReads = new ProductionDeviceLateReads({
    runs: repository.runExecutionSource(ownerId, agentId),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    onFailure: (error) => {
      throw error;
    },
  });
  const mainThread = { read: async () => MAIN };
  lateReads.attach({
    inbox,
    mainThread,
    answersOwner: () => options.answersOwner === true,
  });
  const answers = new ProductionApprovalAnswers({ threadOf: async () => MAIN, mainThread });
  answers.attach(inbox);
  h.actions.authorization.current = productionDeviceActionAuthorization({ ownerScope, registry });
  h.actions.access.current = productionDeviceAccessAsks({
    ownerScope,
    registry,
    locale: async () => options.locale ?? "zh-CN",
    deviceName: async () => "我的 iPhone",
    wanted: (runId) => lateReads.wantedByOwner(runId),
  });
  const arrived = h.actions.lateReads;
  const passOn = async () => {
    for (const late of arrived.splice(0)) await lateReads.arrived(late);
  };
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: repository.perception(),
    devices: (scope) => repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => clock.now(),
  });
  let calls = 0;
  const act = async (runId: string, args: Record<string, unknown>, toolCallId?: string) =>
    (
      (await tools.run(
        {
          runId: createRunId(runId),
          toolCallId: toolCallId ?? `call:${++calls}`,
          capabilityRef: "device.action",
          arguments: args as never,
          dataClassification: "private",
        },
        {
          authorize: async () => undefined,
          holdInTrial: async () => undefined,
          readFile: async () => new Uint8Array(),
          saveFile: async () => "",
          keepPicture: async () => ({ card: "" }),
          markExternalContent: async () => undefined,
        },
      )) as { value: Record<string, unknown> }
    ).value;
  const claim = async () =>
    (await devicePost(h, client, "actions/claim", {})).body["actions"] as Record<string, unknown>[];
  const report = async (id: unknown, body: Record<string, unknown>) =>
    devicePost(h, client, "actions/result", { id, readBack: false, ...body });
  const lacks = async (need: unknown = CALENDAR) => {
    const [delivery] = await claim();
    return report(delivery?.["id"], { outcome: "failed", needs: need });
  };
  const rows = () =>
    repository.deviceActions().list({
      ...perceptionScope,
      deviceId: null,
      states: DEVICE_ACTION_RECORD_STATES,
      limit: 100,
    });
  const cards = async (status = "pending") =>
    ((await store.listApprovals(ownerId, agentId)) as readonly GovernedApprovalRequest[]).filter(
      (card) => card.status === status && card.display?.accessAsk,
    );
  const answer = async (card: GovernedApprovalRequest, decision: "approved" | "denied") => {
    const intent = card.intentSnapshot as GovernedActionIntent;
    const grant = new GrantService({ store, clock, ids }).create({
      kind: "one_time",
      intent,
      approvalRequestId: card.id,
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
    });
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: card.id,
      expectedRevision: card.revision,
      semanticSnapshotHash: card.semanticSnapshotHash,
      response:
        decision === "approved"
          ? { decision, grant, recentAuthenticationRef: null }
          : { decision: "denied" },
    } as never);
    await answers.answered((await store.getApproval(card.id)) as ApprovalRequest);
    await h.actions.service.reconcile(card.id);
    await passOn();
  };
  const finish = async (id: unknown, body: Record<string, unknown>) => {
    const reply = await report(id, body);
    await passOn();
    return reply;
  };
  const board = (threadId = MAIN) =>
    new ProductionApprovalBoard({ ownerId, agentId, store, clock }).board(threadId);
  const cancelled: string[] = [];
  const withdrawal = new ProductionApprovalWithdraw({
    ownerId,
    agentId,
    approvals: store,
    sources: repository.runExecutionSource(ownerId, agentId),
    runs: repository.runLifecycle(ownerId, agentId),
    clock,
    cancelRun: async ({ runId }) => {
      cancelled.push(runId);
    },
    deviceActions: () => h.actions.service,
  });
  const withdraw = async (card: string, threadId = MAIN) =>
    withdrawal.run({
      runId: createRunId("run-later"),
      toolCallId: "call:withdraw",
      capabilityRef: "owner.approval.withdraw",
      arguments: { card },
      dataClassification: "private",
      context: { threadId },
    } as never);
  return {
    board,
    withdraw,
    cancelled,
    h,
    client,
    act,
    claim,
    report,
    finish,
    lacks,
    rows,
    cards,
    answer,
    sent,
    passOn,
    close: () => h.repository.close(),
  };
}

type Owner = Awaited<ReturnType<typeof owner>>;

const only = async (o: Owner): Promise<GovernedApprovalRequest> => {
  const pending = await o.cards();
  expect(pending).toHaveLength(1);
  return pending[0] as GovernedApprovalRequest;
};
const states = async (o: Owner) => (await o.rows()).map(({ state }) => state);
const day = ({ detail }: { detail: Readonly<Record<string, string>> }) => detail["zh-CN"];

describe("[ADR-0449] an action that lacks a permission asks for it in the chat and carries on", () => {
  it("keeps the action, leaves one card in the device's own words, and tells the model it is waiting", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY, "call:read");
    const [delivery] = await o.claim();
    const reply = await o.report(delivery?.["id"], { outcome: "failed", needs: CALENDAR });
    expect(reply).toMatchObject({ status: 200, body: { state: "waiting_owner" } });
    expect((await only(o)).display).toMatchObject({
      displayTitle: "想看一下你的日历",
      bodyPreview: `用来：${day(delivery as never)}`,
      accessAsk: { access: "calendar", deviceId: o.client.deviceId, deviceName: "我的 iPhone" },
      card: { confirm: "继续", rows: [] },
    });
    expect(await o.act("run-1", TODAY, "call:read")).toMatchObject({
      done: false,
      state: "waiting_access",
      note: renderPrompt(TOOL_RESULT_DEVICE_ACTION_WAITING_ACCESS, { name: "日历" }),
    });
    expect(await o.claim()).toEqual([]);
    expect(o.sent).toEqual([]);
    await o.close();
  });

  it("does the same action once it is allowed, days later too, and hands the result back to the conversation", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    o.h.clock.advance(3 * 86_400_000);
    await o.h.actions.service.settle();
    await o.answer(await only(o), "approved");
    expect(o.sent).toEqual([]);
    const [again] = await o.claim();
    expect(again).toMatchObject({ action: "calendar.read", mode: "perform", arguments: DAY });
    expect(Date.parse(again?.["expiresAt"] as string) - Date.parse(o.h.clock.now())).toBe(
      PERCEPTION_CONFIGURATION_DEFAULTS.actionExpirySeconds * 1000,
    );
    await o.finish(again?.["id"], { outcome: "succeeded", evidence: EVENTS });
    expect(o.sent).toHaveLength(1);
    expect(o.sent[0]?.sourceKind).toBe(DEVICE_LATE_READ_EVENT_KIND);
    expect(o.sent[0]?.summary).toContain('"state":"succeeded"');
    await o.close();
  });

  it("hands back a change too, which otherwise nobody would hear about", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", {
      action: "calendar.create",
      arguments: { title: "牙医", start: "2026-11-13T10:00", end: "2026-11-13T11:00" },
    });
    await o.lacks();
    await o.answer(await only(o), "approved");
    const [again] = await o.claim();
    await o.finish(again?.["id"], {
      outcome: "succeeded",
      readBack: true,
      evidence: { done: { eventId: "evt-1" } },
    });
    expect(await states(o)).toEqual(["succeeded"]);
    expect(o.sent.map(({ summary }) => summary)).toEqual([expect.stringContaining("evt-1")]);
    await o.close();
  });

  it("[reverse] when the owner does not allow it, nothing is done, the model is told once, and no second card appears", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    await o.answer(await only(o), "denied");
    expect(await states(o)).toEqual(["rejected"]);
    expect(await o.claim()).toEqual([]);
    expect(await o.cards()).toEqual([]);
    expect(o.sent).toHaveLength(1);
    expect(o.sent[0]?.summary).toContain(
      JSON.stringify(
        renderPrompt(TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_DENIED, { name: "日历" }),
      ),
    );
    await o.close();
  });

  it("when Himawari no longer needs the permission, the card goes everywhere, nobody is told the owner refused, and the phone does nothing", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY, "call:read");
    await o.lacks();
    const card = await only(o);
    expect(await o.act("run-1", TODAY, "call:read")).toMatchObject({ card: card.id });
    expect(await o.board()).toContain(`[${card.id}]`);
    expect(await o.withdraw(card.id)).toMatchObject({ withdrawn: true });
    await o.h.actions.service.settle();
    await o.passOn();
    expect(await o.cards()).toEqual([]);
    expect(await o.board()).toBeUndefined();
    expect(await states(o)).toEqual(["rejected"]);
    expect((await o.rows())[0]?.reasonCode).toBe("authorization_denied");
    expect(o.sent).toEqual([]);
    expect(o.cancelled).toEqual([]);
    expect(await o.claim()).toEqual([]);
    expect(await o.withdraw(card.id)).toMatchObject({ withdrawn: false });
    await o.close();
  });

  it("a card withdrawn earlier does not stop a later request from asking on a new card", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    const first = await only(o);
    await o.withdraw(first.id);
    await o.act("run-1", TOMORROW);
    await o.lacks();
    expect((await only(o)).id).not.toBe(first.id);
    await o.close();
  });

  it("the round that stopped to wait for the withdrawn card is ended too, so nothing stays waiting", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    const database = openQualifiedDatabase(path.join(o.h.stateRoot, "product.sqlite"));
    try {
      database.prepare("UPDATE runs SET status = 'awaiting_approval' WHERE id = 'run-1'").run();
    } finally {
      database.close();
    }
    await o.withdraw((await only(o)).id);
    expect(o.cancelled).toEqual(["run-1"]);
    await o.close();
  });

  it("[reverse] a card of another conversation is not withdrawn from this one", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    const card = await only(o);
    expect(await o.withdraw(card.id, "elsewhere")).toMatchObject({ withdrawn: false });
    expect((await only(o)).id).toBe(card.id);
    expect(await states(o)).toEqual(["waiting_owner"]);
    await o.close();
  });

  it("puts everything that waits for the same permission on one card and does all of it once allowed", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    const first = (await o.claim())[0];
    await o.report(first?.["id"], { outcome: "failed", needs: CALENDAR });
    o.h.clock.advance(1000);
    await o.act("run-1", TOMORROW);
    const second = (await o.claim())[0];
    await o.report(second?.["id"], { outcome: "failed", needs: CALENDAR });
    const card = await only(o);
    expect(card.display?.bodyPreview).toBe(`用来：${day(first as never)}；${day(second as never)}`);
    await o.answer(card, "approved");
    expect((await o.claim()).map(({ id }) => id)).toEqual([first?.["id"], second?.["id"]]);
    await o.close();
  });

  it("asks again for a second, different permission the same action turns out to need", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", { action: "files.find", arguments: { words: ["合同"] } });
    await o.lacks(FILES);
    await o.answer(await only(o), "approved");
    await o.lacks(CALENDAR);
    expect((await only(o)).display?.accessAsk?.access).toBe("calendar");
    expect(await states(o)).toEqual(["waiting_owner"]);
    await o.close();
  });

  it("[reverse] something Himawari thought of itself never brings up a card", async () => {
    const o = await owner();
    await round(o.h, "run-own", "schedule");
    await o.act("run-own", TODAY);
    expect((await o.lacks()).body).toMatchObject({ state: "failed" });
    await o.passOn();
    expect(await o.cards()).toEqual([]);
    expect(o.sent).toMatchObject([{ sourceKind: DEVICE_LATE_READ_UNASKED_EVENT_KIND }]);
    expect(o.sent[0]?.summary).toContain(
      JSON.stringify(
        renderPrompt(TOOL_RESULT_DEVICE_ACTION_REASON_ACCESS_UNASKED, { name: "日历" }),
      ),
    );
    await o.close();
  });

  it("a round that carries on with what the owner asked may still ask for the next permission", async () => {
    const o = await owner({ answersOwner: true });
    await round(o.h, "run-next", "schedule");
    await o.act("run-next", TODAY);
    await o.lacks();
    expect(await o.cards()).toHaveLength(1);
    await o.close();
  });

  it("[reverse] an app that never said it can show the card keeps its own words and gets no card", async () => {
    const o = await owner({ access: undefined });
    await round(o.h, "run-1");
    await o.act("run-1", TODAY, "call:old");
    const [delivery] = await o.claim();
    await o.report(delivery?.["id"], { outcome: "failed", reason: "没有日历权限" });
    expect(await o.cards()).toEqual([]);
    expect(await o.act("run-1", TODAY, "call:old")).toMatchObject({
      state: "failed",
      reason: "没有日历权限",
    });
    await o.act("run-1", TOMORROW);
    expect((await o.lacks()).body).toMatchObject({ state: "failed" });
    expect(await o.cards()).toEqual([]);
    await o.close();
  });

  it("[reverse] refuses a need that is not complete or that comes with a success", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    const [delivery] = await o.claim();
    for (const body of [
      { outcome: "succeeded", needs: CALENDAR },
      { outcome: "failed", needs: { ...CALENDAR, id: "Calendar!" } },
      { outcome: "failed", needs: { id: "calendar", name: CALENDAR.name } },
      { outcome: "failed", needs: { ...CALENDAR, ask: { "zh-CN": "想看一下你的日历" } } },
    ])
      expect((await o.report(delivery?.["id"], body)).status).toBe(400);
    expect(await states(o)).toEqual(["delivered"]);
    await o.close();
  });

  it("takes the card away when the owner turns the ability off or removes the device", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await o.act("run-1", TODAY);
    await o.lacks();
    await only(o);
    const ability = (await o.h.actions.service.abilities()).find(
      ({ action }) => action === "calendar.read",
    );
    await o.h.actions.service.chooseAbility({
      abilityId: ability?.abilityId ?? "",
      choice: "never",
    });
    await o.passOn();
    expect(await o.cards()).toEqual([]);
    expect(o.sent[0]?.summary).toContain(
      JSON.stringify(TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_POLICY.text),
    );
    await o.act("run-1", { action: "files.find", arguments: { words: ["合同"] } });
    await o.lacks(FILES);
    await only(o);
    const device = (await o.h.repository.pairedDevices().listDevices(perceptionScope))[0];
    await revokeDevice(o.h, o.client, device?.revision ?? 0);
    expect(await o.cards()).toEqual([]);
    await o.close();
  });
});

describe("[ADR-0449] Himawari sees what the device could do and may ask for one permission itself", () => {
  it("describes every permission with its state as the device reports it", async () => {
    const o = await owner();
    const described = await o.act("run-none", { action: "describe" });
    expect(described["devices"]).toMatchObject([
      {
        access: [
          { id: "calendar", name: "日历", state: "not_asked" },
          { id: "files", name: "文件夹", state: "denied" },
        ],
      },
    ]);
    await o.close();
  });

  it("brings up the same card on request, without inventing what it is for", async () => {
    const o = await owner({ locale: "en" });
    await round(o.h, "run-1");
    await o.act("run-1", { action: "access.ask", arguments: { access: "files" } });
    await o.lacks(FILES);
    expect((await only(o)).display).toMatchObject({
      displayTitle: "Choose a folder",
      bodyPreview: null,
      card: { confirm: "Continue" },
    });
    await o.close();
  });

  it("[reverse] cannot ask for a permission the device did not report, and it is not a switch in the settings", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await expect(
      o.act("run-1", { action: "access.ask", arguments: { access: "microphone" } }),
    ).rejects.toMatchObject({ code: "DEVICE_ACTION_INPUT_INVALID" });
    expect(await o.rows()).toEqual([]);
    expect((await o.h.actions.service.abilities()).map(({ action }) => action)).not.toContain(
      "access.ask",
    );
    await o.close();
  });
});

describe("[ADR-0449] what the owner turned off is offered back only when the owner asks for it", () => {
  const turnOff = async (o: Owner, name: string) => {
    const abilities = await o.h.actions.service.abilities();
    const abilityId = abilities.find(({ action }) => action === name)?.abilityId ?? "";
    await o.h.actions.service.chooseAbility({ abilityId, choice: "never" });
    return abilityId;
  };
  const choice = async (o: Owner, name: string) =>
    (await o.h.actions.service.abilities()).find(({ action }) => action === name)?.choice;

  it("asks to turn it on with one card any device can answer, then does what was asked", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await turnOff(o, "calendar.read");
    expect((await o.act("run-1", { action: "describe" }))["devices"]).toMatchObject([
      { actions: expect.arrayContaining(["calendar.read"]), turnedOff: ["calendar.read"] },
    ]);
    expect(await o.act("run-1", TODAY)).toMatchObject({ done: false, state: "waiting_access" });
    await o.act("run-1", TOMORROW);
    expect((await only(o)).display).toMatchObject({
      displayTitle: expect.stringMatching(/^打开“.+”$/u),
      bodyPreview: expect.stringMatching(/^用来：.+；.+$/u),
      accessAsk: { access: "ability:calendar.read", deviceId: null },
      card: { confirm: "打开" },
    });
    expect(await o.claim()).toEqual([]);
    await o.answer(await only(o), "approved");
    expect(await choice(o, "calendar.read")).toBe("do");
    const claimed = await o.claim();
    expect(claimed).toHaveLength(2);
    await o.finish(claimed[0]?.["id"], { outcome: "succeeded", evidence: EVENTS });
    expect(o.sent[0]?.sourceKind).toBe(DEVICE_LATE_READ_EVENT_KIND);
    await o.close();
  });

  it("[reverse] what needs the owner's yes anyway gets that one card, not a second one to turn it on", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await turnOff(o, PHONE_LOOK);
    const asked = await o.act("run-1", {
      action: PHONE_LOOK,
      arguments: { app: "乘换案内", goal: "查末班车", minutes: 5 },
    });
    expect(asked).toMatchObject({ done: false });
    expect(await o.cards()).toEqual([]);
    expect(await states(o)).toEqual(["waiting_owner"]);
    expect(await choice(o, PHONE_LOOK)).toBe("never");
    await o.close();
  });

  it("health turned off in the app reaches the device, which asks; until it is on nothing read comes back", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    const settings = await o.h.repository.perception().readSettings(perceptionScope);
    await o.h.repository.perception().writeSettings({
      ...perceptionScope,
      expectedRevision: settings.revision,
      now: o.h.clock.now(),
      values: { ...settings, disabledSenses: ["body"] },
      decisions: [],
    });
    const read = { action: "health.read", arguments: HEALTH_DAY };
    await o.act("run-1", read, "call:health");
    const [delivery] = await o.claim();
    expect(delivery).toMatchObject({ action: "health.read" });
    await o.finish(delivery?.["id"], { outcome: "succeeded", evidence: { done: { steps: 9 } } });
    const again = await o.act("run-1", read, "call:health");
    expect(again).toMatchObject({ state: "switched_off" });
    expect(JSON.stringify(again)).not.toContain("steps");
    await o.close();
  });

  it("when what it needs went away while it was working, says to start again for the card; an older app keeps its own words", async () => {
    const said = async (o: Awaited<ReturnType<typeof owner>>, reason: string) => {
      const read = { action: "files.find", arguments: {} };
      await o.act("run-1", read, `call:${reason}`);
      const [delivery] = await o.claim();
      await o.finish(delivery?.["id"], { outcome: "failed", reason });
      return (await o.act("run-1", read, `call:${reason}`))["note"];
    };
    const o = await owner();
    await round(o.h, "run-1");
    expect(await said(o, "FILES_SWITCHED_OFF")).toBe(TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text);
    expect(await said(o, "FILES_NO_FOLDER")).toBe(TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text);
    expect(await said(o, "FILES_UNREACHABLE")).toBe(TOOL_RESULT_FILES_FOLDER_GONE.text);
    await o.close();
    const older = await owner({ access: undefined });
    await round(older.h, "run-1");
    expect(await said(older, "FILES_NO_FOLDER")).toBe(TOOL_RESULT_FILES_NO_FOLDER.text);
    await older.close();
  });

  it("carries on by itself when it is turned on in the settings instead, and takes the card away", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    const abilityId = await turnOff(o, "calendar.read");
    await o.act("run-1", TODAY);
    await only(o);
    await o.h.actions.service.chooseAbility({ abilityId, choice: "do" });
    expect(await o.cards()).toEqual([]);
    expect(await o.claim()).toMatchObject([{ action: "calendar.read", arguments: DAY }]);
    await o.close();
  });

  it("[reverse] stays off and nothing is done when the owner leaves it off", async () => {
    const o = await owner();
    await round(o.h, "run-1");
    await turnOff(o, "calendar.read");
    await o.act("run-1", TODAY);
    await o.answer(await only(o), "denied");
    expect(await choice(o, "calendar.read")).toBe("never");
    expect(await o.claim()).toEqual([]);
    expect(o.sent).toHaveLength(1);
    expect(o.sent[0]?.summary).toContain("用户没有允许");
    await o.close();
  });

  it("[reverse] Himawari's own idea, or an app that cannot show the card, leaves it off without a word", async () => {
    for (const [options, source] of [
      [{}, "schedule"],
      [{ access: undefined }, undefined],
    ] as const) {
      const o = await owner(options);
      await round(o.h, "run-1", source);
      await turnOff(o, "calendar.read");
      expect(await o.act("run-1", TODAY)).toMatchObject({
        state: "rejected",
        reason: TOOL_RESULT_DEVICE_ACTION_REASON_DEVICE_POLICY.text,
      });
      expect(await o.cards()).toEqual([]);
      await o.close();
    }
  });
});
