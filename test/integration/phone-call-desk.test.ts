import {
  type PhoneCallCard,
  PhoneCallDesk,
  type PhoneCallDeskOptions,
  PhoneCallPaperStore,
  type PhoneCallPlan,
  type PhoneCallReport,
  type PhoneCallResult,
  type PhonePlacedFile,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { phoneNumberCheck } from "@himawari-agent/platform-node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scope, usePhoneCallStore } from "./phone-calls.fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const NOON = "2026-12-24T03:00:00.000Z";
const MINUTE = 60_000;
const card: PhoneCallCard = {
  shop: "鮨みなと",
  onBehalfOf: "林",
  errand: "席の予約",
  openingRequest: "19時から2名で予約できますでしょうか。",
  mayAgreeTo: null,
  bookingName: "ハヤシ",
  callbackNumber: "050-0000-0000",
  mayAlsoTell: [],
};
const plan: PhoneCallPlan = {
  number: "03-3541-1151",
  numberFrom: "https://sushi.example/",
  purpose: "1 月 16 日周六，两位",
  card,
  callAt: null,
  triesAllowed: 2,
  retryAfterMinutes: 30,
};

function talked(outcome: PhoneCallResult["outcome"]): PhoneCallReport {
  return {
    answered: true,
    over: {
      endedBy: "himawari",
      result: {
        outcome,
        agreed: null,
        conversation: [{ speaker: "shop", words: "はい、鮨みなとです。" }],
      },
    },
  };
}

describe("the desk that places Himawari's phone calls", () => {
  useSqliteContractExecution("direct");
  const phoneCallStore = usePhoneCallStore();
  const desks: PhoneCallDesk[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(NOON), toFake: ["Date", "setTimeout", "clearTimeout"] });
  });
  afterEach(async () => {
    await Promise.all(desks.splice(0).map((desk) => desk.close()));
    vi.useRealTimers();
  });

  async function fixture() {
    const now = () => new Date().toISOString();
    const { file, store, payloads, protector } = await phoneCallStore(now);
    const rung: string[] = [];
    const told: PhonePlacedFile[] = [];
    const failures: unknown[] = [];
    const calls: PhoneCallDeskOptions["call"][] = [];
    let ids = 0;
    const newId = () => `id-${++ids}`;
    const desk = (remembersRefusals = true) => {
      const made = new PhoneCallDesk({
        scope,
        store,
        papers: new PhoneCallPaperStore({ scope, payloads, protector, newId }),
        clock: { now },
        newId,
        checkNumber: phoneNumberCheck({
          country: "JP",
          rates: { FIXED_LINE: { yenHundredths: 1_056, everySeconds: 180 } },
        }),
        month: () => ({ from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" }),
        limits: { mostYenAMonth: 50, mostMinutesACall: 6, lateByMostMinutes: 20 },
        call: (request) => {
          rung.push(`${request.number} ${now().slice(11, 16)}`);
          const next = calls.shift();
          if (!next) throw new Error("NOT_EXPECTED_TO_RING");
          return next(request);
        },
        remembersRefusals,
        tell: async (file_) => {
          if ("papers" in file_) told.push(file_);
          return true;
        },
        onFailure: (error) => failures.push(error),
      });
      desks.push(made);
      return made;
    };
    const settled = async () => {
      for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
    };
    const pass = async (minutes: number) => {
      await settled();
      await vi.advanceTimersByTimeAsync(minutes * MINUTE);
      await settled();
    };
    return { desk, store, rung, told, failures, calls, pass, file };
  }

  it("[ADR-0402] rings when it is time, tries again half an hour later, then reports once", async () => {
    const { desk: open, rung, told, calls, pass, store, file } = await fixture();
    const desk = open();
    await desk.open();
    calls.push(
      async () => ({ answered: false, why: "no_answer" }),
      async ({ onStage }) => {
        onStage("talking");
        await new Promise((resolve) => setTimeout(resolve, 4 * MINUTE));
        return talked("booked");
      },
    );
    const { id } = await desk.place({ ...plan, callAt: "2026-12-24T03:10:00.000Z" }, null);
    await pass(9);
    expect(rung).toEqual([]);
    await pass(1);
    expect(rung).toEqual(["+81335411151 03:10"]);
    expect(told).toEqual([]);
    await pass(29);
    expect(rung).toHaveLength(1);
    await pass(1);
    expect(rung).toEqual(["+81335411151 03:10", "+81335411151 03:40"]);
    await pass(4);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      record: { id, tries: 2, yenHundredths: 2_112, heldYenHundredths: 0 },
      papers: {
        plan: { purpose: plan.purpose },
        tries: [
          { talkedFor: 0, report: { answered: false, why: "no_answer" } },
          { talkedFor: 240, report: { answered: true, over: { result: { outcome: "booked" } } } },
        ],
      },
    });
    expect(await store.listUntold({ ...scope, limit: 5 })).toEqual([]);
    const database = openQualifiedDatabase(file);
    expect(database.prepare("SELECT ref FROM payloads").all()).toHaveLength(1);
    database.close();
  });

  it("[ADR-0402] stops after the tries the owner agreed to", async () => {
    const { desk: open, rung, told, calls, pass } = await fixture();
    const desk = open();
    await desk.open();
    calls.push(
      async () => ({ answered: false, why: "busy" }),
      async () => ({ answered: false, why: "no_answer" }),
    );
    await desk.place(plan, null);
    await pass(30);
    await pass(120);
    expect(rung).toHaveLength(2);
    expect(told.map(({ papers }) => papers.tries.length)).toEqual([2]);
  });

  it("[ADR-0402] never rings a shop again that takes no calls from an AI", async () => {
    const { desk: open, calls, pass } = await fixture();
    const desk = open();
    await desk.open();
    calls.push(async () => talked("takes_no_ai"));
    expect(await desk.check(plan)).toMatchObject({ kind: "ready", mostYenHundredths: 2_112 });
    await desk.place(plan, null);
    await pass(0);
    expect(await desk.check({ ...plan, number: "+81 3 3541 1151" })).toEqual({
      kind: "takes_no_ai",
      refusedAt: NOON,
    });
  });

  it("[ADR-0402] a practice call never bars the real shop", async () => {
    const { desk: open, calls, pass, told } = await fixture();
    const desk = open(false);
    await desk.open();
    calls.push(async () => talked("takes_no_ai"));
    await desk.place(plan, null);
    await pass(0);
    expect(told).toHaveLength(1);
    expect(await desk.check(plan)).toMatchObject({ kind: "ready" });
  });

  it("[ADR-0402] says beforehand when the calls could cost more than the month allows", async () => {
    const { desk: open, store } = await fixture();
    const desk = open();
    const later = { ...plan, callAt: "2026-12-25T03:00:00.000Z" };
    await desk.place(later, null);
    expect(await desk.check(plan)).toMatchObject({ overMonth: false });
    await desk.place(later, null);
    expect(await desk.check(plan)).toMatchObject({
      overMonth: true,
      month: { yenHundredths: 4_224, mostYen: 50 },
    });
    await store.setMostYenAMonth({ ...scope, mostYenAMonth: 1_500 });
    expect(await desk.check(plan)).toMatchObject({ overMonth: false });
    expect(await desk.check({ ...plan, number: "119" })).toEqual({
      kind: "not_callable",
      why: "not_a_full_number",
    });
  });

  it("[ADR-0402] a phone switched off after the owner agreed rings nobody", async () => {
    const { desk: open, store, rung, told, pass } = await fixture();
    const desk = open();
    await desk.open();
    await desk.place({ ...plan, callAt: "2026-12-24T03:10:00.000Z" }, null);
    await store.setPaused({ ...scope, paused: true, now: NOON });
    expect(await desk.check(plan)).toEqual({ kind: "phone_off" });
    await pass(10);
    expect(rung).toEqual([]);
    expect(told[0]?.papers.tries[0]?.report).toEqual({ answered: false, why: "phone_off" });
  });

  it("[ADR-0402] the owner can stop a call that waits and one that is going on", async () => {
    const { desk: open, rung, told, calls, pass } = await fixture();
    const desk = open();
    await desk.open();
    const waiting = await desk.place({ ...plan, callAt: "2026-12-24T03:10:00.000Z" }, null);
    expect(await desk.stop(waiting.id)).toBe(true);
    await pass(10);
    expect(rung).toEqual([]);
    calls.push(
      ({ signal, onStage }) =>
        new Promise((resolve) => {
          onStage("talking");
          signal.addEventListener("abort", () => resolve(talked("ask_owner")));
        }),
    );
    const running = await desk.place(plan, null);
    await pass(1);
    expect(told).toHaveLength(1);
    expect(await desk.stop(running.id)).toBe(true);
    await pass(0);
    expect(told.map(({ papers }) => papers.tries[0]?.report.answered)).toEqual([false, true]);
    expect(await desk.stop(running.id)).toBe(false);
  });

  it("[ADR-0402] ends a call by itself once it lasts longer than any booking should", async () => {
    const { desk: open, told, calls, pass } = await fixture();
    const desk = open();
    await desk.open();
    calls.push(
      ({ signal, onStage }) =>
        new Promise((resolve) => {
          onStage("talking");
          signal.addEventListener("abort", () => resolve(talked("ask_owner")));
        }),
    );
    await desk.place(plan, null);
    await pass(5);
    expect(told).toEqual([]);
    await pass(1);
    expect(told).toHaveLength(1);
  });

  it("[ADR-0402] after a restart it owns up to the call that was cut and never rings hours late", async () => {
    const { desk: open, store, rung, told, pass, failures } = await fixture();
    const before = open();
    const cut = await before.place(plan, null);
    const waiting = await before.place({ ...plan, callAt: "2026-12-24T03:10:00.000Z" }, null);
    await store.start({ ...scope, id: cut.id, now: NOON });
    await pass(60);
    await open().open();
    await pass(0);
    expect(rung).toEqual([]);
    expect(told.map(({ record, papers }) => [record.id, papers.tries[0]?.report])).toEqual([
      [cut.id, { answered: false, why: "interrupted" }],
      [waiting.id, { answered: false, why: "too_late" }],
    ]);
    expect(failures).toEqual([]);
  });
});
