import path from "node:path";
import {
  fixedTimeZone,
  PERCEPTION_CONFIGURATION_DEFAULTS,
  PERCEPTION_RECORD_TYPE_NAMES,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  TOOL_RESULT_HEALTH_SWITCHED_OFF,
  TOOL_RESULT_HEALTH_UNREADABLE_FAILED,
  TOOL_RESULT_HEALTH_UNREADABLE_LOCKED,
  TOOL_RESULT_HEALTH_UNREADABLE_OFFLINE,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionPerceptionTools } from "../../apps/agent-service/src/production-perception-tools.ts";
import { runtimeEnvironmentNotice } from "../../apps/agent-service/src/production-run-policy.ts";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
} from "../fixtures/device-api-harness.ts";
import {
  addRun,
  connectDevice,
  deviceGet,
  devicePost,
  perceptionScope,
  saveHealth,
} from "../fixtures/perception-test-client.ts";

afterEach(removeDeviceHarnessDirectories);

const TODAY = "2026-11-12";
const YESTERDAY = "2026-11-11";
const STEPS = { stepCount: { value: 3120, unit: "count" } };
const WEIGHT = { bodyMass: { value: 60, unit: "kg" } };
const ASKED = { from: `${YESTERDAY}T00:00`, to: `${TODAY}T23:59` };

function dayBefore(day: string, count: number) {
  return new Date(Date.parse(day) - count * 86_400_000).toISOString().slice(0, 10);
}

function kept(h: Harness, fromDay = "2000-01-01", toDay = "2099-12-31") {
  return h.repository.perception().readHealthFallback({ ...perceptionScope, fromDay, toDay });
}

async function phone(h: Harness): Promise<PairedClient> {
  const client = await pairAndConfirm(h);
  const supported = await devicePost(h, client, "actions/supported", { actions: ["health.read"] });
  expect(supported.body["actions"]).toEqual(["health.read"]);
  await addRun(h, "run-1");
  return client;
}

function ask(h: Harness, readMaximumCharacters?: number) {
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: h.repository.perception(),
    devices: (scope) => h.repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => ({
      ...h.perceptionConfiguration.current,
      ...(readMaximumCharacters === undefined ? {} : { readMaximumCharacters }),
    }),
    ...h.actions.tools,
    recordUse: (use) =>
      h.repository
        .perception()
        .recordUse({ ...perceptionScope, ...use, usedAtMs: Date.parse(h.clock.now()) }),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => h.clock.now(),
  });
  let calls = 0;
  return async (args: Record<string, unknown> = {}) =>
    (
      (await tools.run(
        {
          runId: createRunId("run-1"),
          toolCallId: `call:${++calls}`,
          capabilityRef: "device.action",
          arguments: { action: "health.read", arguments: { ...ASKED, ...args } } as never,
          dataClassification: "private",
        },
        {
          authorize: async () => undefined,
          holdInTrial: async () => undefined,
          readFile: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
          saveFile: async () => "",
          keepPicture: async () => ({ card: "" }),
          markExternalContent: async () => undefined,
        },
      )) as { value: Record<string, unknown> }
    ).value;
}

function offline(h: Harness) {
  h.perceptionConfiguration.current = {
    ...PERCEPTION_CONFIGURATION_DEFAULTS,
    actionWaitSeconds: 0,
  };
}

async function uses(h: Harness) {
  return (await h.perception.healthOverview(perceptionScope)).uses.length;
}

describe("[ADR-0380] the health copy the server keeps for when the phone cannot be read", () => {
  it("replaces a day when it is read again, keeps 30 days counting today, and drops older ones", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const oldest = dayBefore(TODAY, 29);
    await saveHealth(h, client, [
      { day: TODAY, figures: { stepCount: { value: 100, unit: "count" }, ...WEIGHT } },
      { day: oldest, figures: STEPS },
      { day: dayBefore(TODAY, 30), figures: STEPS },
    ]);
    h.clock.advance(60_000);
    const saved = await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    expect(saved).toEqual({ switchedOn: true, asOf: h.clock.now() });
    expect((await kept(h)).days).toEqual([
      { day: TODAY, figures: STEPS },
      { day: oldest, figures: STEPS },
    ]);
  });

  it("drops days past 30 when nothing new arrives, and stops saying how far it reaches once empty", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    h.clock.advance(29 * 86_400_000);
    await h.perception.prune(perceptionScope);
    expect((await kept(h)).days).toHaveLength(1);
    h.clock.advance(86_400_000);
    await h.perception.prune(perceptionScope);
    expect(await kept(h)).toEqual({ switchedOn: true, asOfMs: null, days: [] });
  });

  it("stops updating when the switch goes off, and keeps what it has until the owner deletes it", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const { asOf } = await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    h.clock.advance(60_000);
    const off = await devicePost(h, client, "health/fallback", { switchedOn: false });
    expect(off.body).toEqual({ switchedOn: false, asOf });
    expect((await kept(h)).days).toHaveLength(1);
    const deleted = await devicePost(h, client, "health/fallback/delete", {});
    expect([deleted.status, deleted.body]).toEqual([200, { days: 1 }]);
    expect(await kept(h)).toEqual({ switchedOn: false, asOfMs: null, days: [] });
  });

  it("[reverse] refuses a malformed copy, a future reading and figures sent with the switch off", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const good = {
      switchedOn: true,
      readAt: h.clock.now(),
      days: [{ day: TODAY, figures: STEPS }],
    };
    for (const body of [
      { ...good, switchedOn: false },
      { ...good, extra: 1 },
      { ...good, readAt: "2027-01-01T00:00:00.000Z" },
      { ...good, days: [{ day: "2026-02-31", figures: STEPS }] },
      { ...good, days: [good.days[0], good.days[0]] },
      { ...good, days: [{ day: TODAY, figures: { stepCount: { value: 1 } } }] },
      { ...good, days: [{ day: TODAY, figures: { "bad kind": { value: 1, unit: "count" } } }] },
      { ...good, days: [{ day: TODAY, figures: { stepCount: { label: "x", value: 1 } } }] },
    ]) {
      const result = await devicePost(h, client, "health/fallback", body);
      expect(result.status, JSON.stringify(body)).toBe(400);
    }
    expect((await kept(h)).days).toEqual([]);
  });

  it("tells the App how many days to send under a new name, so an App installed before this still reads its settings", async () => {
    const h = await harness();
    const { body } = await deviceGet(h, await pairAndConfirm(h), "config");
    const { perception } = body as { perception: Record<string, unknown> };
    expect(perception).toMatchObject({ healthFallbackDays: 30 });
    expect(perception).not.toHaveProperty("health");
  });

  it("leaves no other way to read health: perception records hold no health type", () => {
    expect(PERCEPTION_RECORD_TYPE_NAMES.filter((name) => name.startsWith("health."))).toEqual([]);
  });

  it("tells the model in every round to read health from the phone, not from what was sensed", () => {
    const device = runtimeEnvironmentNotice({ coding: false, workspaceRoot: null })
      .split("\n")
      .filter((line) => line.includes("device_action"));
    expect(device).toHaveLength(1);
    expect(device[0]).toContain("health.read");
  });
});

describe("[ADR-0380] health.read asks the phone first and says when it falls back", () => {
  it("answers from the phone when it can be read, never mixing in the copy", async () => {
    const h = await harness();
    const client = await phone(h);
    await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    const live = { readAt: "2026-11-12T12:00", entries: [{ kind: "stepCount", sum: 3300 }] };
    const device = await connectDevice(h, client, () => ({
      outcome: "succeeded",
      readBack: false,
      evidence: { done: live },
    }));
    const answer = await ask(h)({ kinds: ["stepCount"], each: "total" });
    expect(answer).toMatchObject({ done: true, evidence: { done: live } });
    expect(answer).not.toHaveProperty("fallback");
    expect(device.claimed[0]?.["arguments"]).toEqual({
      ...ASKED,
      kinds: ["stepCount"],
      each: "total",
    });
    expect(await uses(h)).toBe(0);
    await device.close();
  });

  it("uses the copy with its time when the phone is locked, only for the days and kinds asked", async () => {
    const h = await harness();
    const client = await phone(h);
    await saveHealth(h, client, [
      { day: TODAY, figures: { ...STEPS, ...WEIGHT } },
      { day: YESTERDAY, figures: WEIGHT },
      { day: dayBefore(TODAY, 3), figures: STEPS },
    ]);
    const device = await connectDevice(h, client, () => ({
      outcome: "failed",
      readBack: false,
      reason: "HEALTH_LOCKED",
    }));
    const answer = await ask(h)({ kinds: ["stepCount"] });
    expect(answer).toMatchObject({
      done: false,
      state: "phone_unreadable",
      fallback: { days: [{ day: TODAY, figures: STEPS }], truncated: false },
    });
    const { asOf } = answer["fallback"] as { asOf: string };
    expect(answer["note"]).toContain(TOOL_RESULT_HEALTH_UNREADABLE_LOCKED.text);
    expect(answer["note"]).toContain(asOf);
    await device.close();
  });

  it("uses the copy when the phone is offline without asking the owner to open the App", async () => {
    const h = await harness();
    offline(h);
    const client = await phone(h);
    await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    const answer = await ask(h)();
    expect(answer).toMatchObject({ fallback: { days: [{ day: TODAY, figures: STEPS }] } });
    expect(answer["note"]).toContain(TOOL_RESULT_HEALTH_UNREADABLE_OFFLINE.text);
    expect(h.actions.openRequests).toEqual([]);
  });

  it("does not come back later to a question the copy already answered", async () => {
    const h = await harness();
    offline(h);
    const client = await phone(h);
    await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    const device = await connectDevice(h, client);
    expect(await ask(h)()).toHaveProperty("fallback");
    await expect.poll(() => device.claimed.length).toBe(1);
    const report = { id: device.claimed[0]?.["id"], outcome: "succeeded", readBack: false };
    const reported = await devicePost(h, client, "actions/result", { ...report, evidence: {} });
    expect(reported.body).toEqual({ state: "succeeded", replayed: false });
    expect(h.actions.lateReads).toEqual([]);
    await device.close();
  });

  it("cuts a long copy at the reading limit and says so", async () => {
    const h = await harness();
    offline(h);
    const client = await phone(h);
    await saveHealth(h, client, [
      { day: TODAY, figures: STEPS },
      { day: YESTERDAY, figures: STEPS },
    ]);
    const answer = await ask(h, 100)();
    expect(answer).toMatchObject({ fallback: { days: [{ day: TODAY }], truncated: true } });
  });

  it("[reverse] says the phone could not be read, without figures, when there is no copy", async () => {
    const h = await harness();
    const client = await phone(h);
    await saveHealth(h, client, []);
    const device = await connectDevice(h, client, () => ({
      outcome: "failed",
      readBack: false,
      reason: "HEALTH_READ_FAILED",
    }));
    const answer = await ask(h)();
    expect(answer).toMatchObject({ done: false, state: "phone_unreadable" });
    expect(answer).not.toHaveProperty("fallback");
    expect(answer["note"]).toContain(TOOL_RESULT_HEALTH_UNREADABLE_FAILED.text);
    await device.close();
  });

  it("[reverse] says the switch is off, whether the phone says so, the server knows, or the sense is off", async () => {
    const h = await harness();
    const client = await phone(h);
    await saveHealth(h, client, [{ day: TODAY, figures: STEPS }]);
    const off = { done: false, state: "switched_off", note: TOOL_RESULT_HEALTH_SWITCHED_OFF.text };
    const device = await connectDevice(h, client, () => ({
      outcome: "failed",
      readBack: false,
      reason: "HEALTH_SWITCHED_OFF",
    }));
    const said = await ask(h)();
    expect(said).toMatchObject(off);
    expect(said).not.toHaveProperty("fallback");
    await device.close();

    offline(h);
    await devicePost(h, client, "health/fallback", { switchedOn: false });
    expect(await ask(h)()).toMatchObject(off);

    await devicePost(h, client, "health/fallback", {
      switchedOn: true,
      readAt: h.clock.now(),
      days: [],
    });
    const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    try {
      const before = database.prepare("SELECT count(*) AS n FROM device_actions").get();
      database
        .prepare(
          `INSERT INTO perception_settings
             (owner_id, agent_id, revision, disabled_senses, retention_days, limit_overrides, updated_at)
           VALUES (?, ?, 1, '["body"]', '{}', '{}', ?)`,
        )
        .run(perceptionScope.ownerId, perceptionScope.agentId, h.clock.now());
      expect(await ask(h)()).toMatchObject(off);
      expect(database.prepare("SELECT count(*) AS n FROM device_actions").get()).toEqual(before);
    } finally {
      database.close();
    }
  });
});
