import {
  type ApplePushSendRequest,
  type ApplePushSendResult,
  type PairedDeviceScope,
  type PhoneCallActivityRegistration,
  PhoneCallsLive,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { PhoneCallLockScreen } from "../src/production-phone-lock-screen.js";

const NOW = "2026-12-24T03:00:00.000Z";
const NOW_SECONDS = Date.parse(NOW) / 1000;
const scope = { ownerId: "owner-1", agentId: "agent-1" } as PairedDeviceScope;
const START = "aa";
const CARD = "bb";

function registration(callId: string, token: string): PhoneCallActivityRegistration {
  return {
    ...scope,
    deviceId: "dev_1",
    callId,
    token,
    environment: "production",
    topic: "win.siyi.himawari.app",
    locale: "zh-CN",
    updatedAt: NOW,
  };
}

function setup(
  rows: PhoneCallActivityRegistration[],
  answers: (request: ApplePushSendRequest) => ApplePushSendResult = () => ({ kind: "sent" }),
) {
  const failures: unknown[] = [];
  const clock = { now: () => NOW };
  const live = new PhoneCallsLive({
    clock,
    newId: () => "question-1",
    onFailure: (error) => failures.push(error),
  });
  const sent: { token: string; aps: Record<string, unknown> }[] = [];
  const lockScreen = new PhoneCallLockScreen({
    scope,
    live,
    store: {
      listPhoneActivities: async () => [...rows],
      savePhoneActivity: async (one) => {
        rows.push(one);
      },
      removePhoneActivity: async ({ deviceId, callId }) => {
        const at = rows.findIndex((one) => one.deviceId === deviceId && one.callId === callId);
        if (at >= 0) rows.splice(at, 1);
        return at >= 0;
      },
    },
    sender: {
      send: async (request: ApplePushSendRequest) => {
        sent.push({ token: request.token, aps: JSON.parse(request.payload).aps });
        return answers(request);
      },
      close: async () => undefined,
    } as never,
    configuration: () =>
      ({ topics: ["win.siyi.himawari.app"], environments: ["production"] }) as never,
    longestCallSeconds: 640,
    clock,
    onDelivery: () => undefined,
    onFailure: (error) => failures.push(error),
  });
  const events = () => sent.map(({ token, aps }) => [token, aps["event"], aps["content-state"]]);
  return { live, lockScreen, sent, rows, failures, events };
}

const state = (phase: string, talkingSince: number | null = null) => ({ phase, talkingSince });

describe("the phone call on the lock screen", () => {
  it("[ADR-0402] starts when it dials, follows the call, and ends with it", async () => {
    const { live, lockScreen, sent, rows, failures, events } = setup([registration("", START)]);
    const air = live.begin("call-1", "鮨みなと");
    await lockScreen.settled();
    expect(sent).toEqual([]);
    air.onStage("dialing");
    air.onStage("ringing");
    await lockScreen.settled();
    expect(sent[0]?.aps).toMatchObject({
      "attributes-type": "PhoneCallAttributes",
      attributes: { callId: "call-1", shop: "鮨みなと" },
      alert: { title: "正在给鮨みなと打电话", body: "点开能看到说了什么" },
      "stale-date": NOW_SECONDS + 640,
    });
    rows.push(registration("call-1", CARD));
    lockScreen.arrived("call-1");
    air.onStage("talking");
    air.onSaid([{ speaker: "himawari", words: "もしもし" }]);
    air.onSaid([{ speaker: "shop", words: "はい" }]);
    const asking = air.owner.ask({ offer: null, shopSaid: "二十時なら" } as never, {
      mostMs: 20_000,
      signal: new AbortController().signal,
    });
    await lockScreen.settled();
    live.answer("call-1", "question-1", true);
    await asking;
    air.onOwnerOnLine("yes");
    await lockScreen.settled();
    air.over();
    await lockScreen.settled();
    expect(events()).toEqual([
      [START, "start", state("dialing")],
      [CARD, "update", state("asking", NOW_SECONDS)],
      [CARD, "update", state("yours", NOW_SECONDS)],
      [CARD, "end", state("over")],
    ]);
    expect(rows).toEqual([registration("", START)]);
    expect(failures).toEqual([]);
  });

  it("ends a card whose token only arrives after the call is over", async () => {
    const { live, lockScreen, rows, events } = setup([registration("", START)]);
    const air = live.begin("call-1", "鮨みなと");
    air.onStage("dialing");
    air.over();
    await lockScreen.settled();
    rows.push(registration("call-1", CARD));
    lockScreen.arrived("call-1");
    await lockScreen.settled();
    expect(events().at(-1)).toEqual([CARD, "end", state("over")]);
    expect(rows).toHaveLength(1);
  });

  it("clears the cards of calls that a restart cut off", async () => {
    const { lockScreen, events } = setup([
      registration("", START),
      registration("call-before", CARD),
    ]);
    lockScreen.open();
    await lockScreen.settled();
    expect(events()).toEqual([[CARD, "end", state("over")]]);
  });

  it("forgets a phone Apple says is gone, and shows nothing without a phone", async () => {
    const gone = setup([registration("", START)], () => ({ kind: "gone", code: "APNS_GONE" }));
    gone.live.begin("call-1", "鮨みなと").onStage("dialing");
    await gone.lockScreen.settled();
    expect(gone.rows).toEqual([]);
    const nobody = setup([]);
    nobody.live.begin("call-1", "鮨みなと").onStage("dialing");
    await nobody.lockScreen.settled();
    expect(nobody.sent).toEqual([]);
  });
});
