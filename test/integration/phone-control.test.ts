import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  PhoneCallDesk,
  PhoneCallPaperStore,
  type PhoneCallPlan,
  type PhoneCallReport,
  PhoneCallsLive,
  type PhoneLiveCall,
  type PhoneMessage,
} from "@himawari-agent/application";
import { type GatewayV2Command, gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createProductionApprovalGateway } from "../../apps/agent-service/src/production-approval-gateway.ts";
import { ProductionPhoneControl } from "../../apps/agent-service/src/production-phone-control.ts";
import { fixture as message } from "../../packages/gateway-contracts/test/gateway-v2.fixture.ts";
import { attachDeviceBrowserLive } from "../../packages/platform-node/src/device-browser-live.ts";
import { neighbour, scope, usePhoneCallStore } from "./phone-calls.fixture.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const NOON = "2026-12-24T03:00:00.000Z";
const HOST = "agent.example.test";
const SUSHI = "+81335411151";
const plan: PhoneCallPlan = {
  number: SUSHI,
  numberFrom: "https://sushi.example/",
  purpose: "周六晚上两位的位子",
  card: {
    shop: "鮨みなと",
    onBehalfOf: "林",
    errand: "席の予約",
    openingRequest: "19時から2名で予約できますでしょうか。",
    mayAgreeTo: null,
    bookingName: "ハヤシ",
    callbackNumber: "050-0000-0000",
    mayAlsoTell: [{ what: "过敏", value: "虾" }],
  },
  callAt: null,
  triesAllowed: 1,
  retryAfterMinutes: 30,
};
const offer = {
  date: "2027-01-16",
  time: "20:30",
  people: 2,
  yenPerPerson: null,
  otherTerms: null,
};

function over(outcome: "booked" | "takes_no_ai"): PhoneCallReport {
  return {
    answered: true,
    over: {
      endedBy: "himawari",
      result: {
        outcome,
        agreed: outcome === "booked" ? offer : null,
        conversation: [
          { speaker: "shop", words: "はい、鮨みなとです。", meaning: "您好，鮨みなと。" },
          { speaker: "himawari", words: "ありがとう\nございます。" },
        ],
      },
    },
  };
}

describe("what the phone app sees and does with Himawari's calls", () => {
  useSqliteContractExecution("direct");
  const phoneCallStore = usePhoneCallStore();
  const closers: (() => unknown)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0).toReversed()) await close();
  });

  async function fixture() {
    let ids = 0;
    const newId = () => `id-${String(++ids).padStart(3, "0")}`;
    const clock = { now: () => new Date(Date.parse(NOON) + ids * 1000).toISOString() };
    const { repository, store, payloads, protector } = await phoneCallStore(clock.now);
    const failures: unknown[] = [];
    const onFailure = (error: unknown) => failures.push(error);
    const live = new PhoneCallsLive({ clock, newId, onFailure });
    const talks: ((
      talk: ReturnType<PhoneCallsLive["begin"]>,
      signal: AbortSignal,
    ) => Promise<PhoneCallReport>)[] = [];
    const told: string[] = [];
    const desk = new PhoneCallDesk({
      scope,
      store,
      papers: new PhoneCallPaperStore({ scope, payloads, protector, newId }),
      clock,
      newId,
      checkNumber: (number) => ({
        callable: true,
        number,
        rate: { yenHundredths: 1_056, everySeconds: 180 },
      }),
      month: () => ({ from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" }),
      limits: { mostYenAMonth: 1_500, mostMinutesACall: 6, lateByMostMinutes: 20 },
      call: async ({ callId, card, onStage, signal }) => {
        const talk = live.begin(callId, card.shop);
        const next = talks.shift();
        if (!next) throw new Error("NOT_EXPECTED_TO_RING");
        onStage("talking");
        talk.onStage("talking");
        try {
          return await next(talk, signal);
        } finally {
          talk.over();
        }
      },
      tell: async ({ record }) => {
        told.push(record.id);
        return true;
      },
      onFailure,
    });
    closers.push(() => desk.close());
    await desk.open();
    const control = new ProductionPhoneControl({
      scope,
      desk,
      live,
      number: "050-0000-0000",
      shownNumber: (number) => number.replace("+81", "0"),
      shopTimeZone: "Asia/Tokyo",
      clock,
    });
    const owner = { actorType: "owner", actorId: scope.ownerId };
    const authority = { deploymentId: "deployment-phone", authorityEpoch: 1, fencingToken: 1 };
    const app = createProductionApprovalGateway({
      configuration: scope,
      repository,
      authority: () => authority as never,
      executionAuthority: () => authority as never,
      clock,
      access: { authorize: async () => ({ allowed: true, reasonCode: "TEST_OWNER" }) },
      recentAuthentication: { assertRecentAuthentication: async () => ({}) as never },
      phoneControl: control,
    });
    const signedIn = {
      ownerId: scope.ownerId,
      subjectId: scope.ownerId,
      deviceId: "device-1",
      authenticatedAt: NOON,
      authenticationRef: "auth-1",
    };
    const said = (kind: "command" | "query", type: string, payload: object) => ({
      ...message(kind, type, payload),
      scope,
      actor: owner,
      authority,
    });
    const read = async (type: string, payload: object = {}) => {
      const snapshot = await app.request(signedIn as never, said("query", type, payload) as never);
      return gatewayV2MessageSchema.parse(snapshot).payload;
    };
    const act = async (type: string, payload: object) => {
      const result = await app.request(signedIn as never, said("command", type, payload) as never);
      if (!("resultRef" in result)) throw new Error("NOT_A_COMMAND_RESULT");
      return result;
    };
    const actPastTheGateway = (type: string, payload: object, more: object) =>
      control.execute({
        ...said("command", type, payload),
        ...more,
      } as unknown as GatewayV2Command);
    const called = async (outcome: "booked" | "takes_no_ai") => {
      talks.push(async () => over(outcome));
      const { id } = await desk.place(plan, null);
      await expect.poll(() => told.includes(id)).toBe(true);
      return id;
    };
    const received = async (message: Omit<PhoneMessage, "earlierCallId" | "talkedFor">) => {
      const papers = new PhoneCallPaperStore({ scope, payloads, protector, newId });
      const now = clock.now();
      const { id } = await store.add({
        ...scope,
        id: newId(),
        threadId: null,
        direction: "received",
        number: message.number,
        contentRef: await papers.write({ ...message, earlierCallId: null, talkedFor: 32 }, now),
        progress: { kind: "calling", since: now },
        triesAllowed: 1,
        heldYenHundredths: 0,
        now,
      });
      return id;
    };
    return {
      received,
      act,
      actPastTheGateway,
      called,
      control,
      desk,
      failures,
      live,
      read,
      talks,
      told,
    };
  }

  async function gateway(control: ProductionPhoneControl, ownerId: string = scope.ownerId) {
    const server = createServer();
    const closing = new AbortController();
    attachDeviceBrowserLive(server, {
      publicOrigin: new URL(`https://${HOST}`),
      closing: closing.signal,
      devices: { authenticate: async () => ({ authentication: { ownerId } }) as never },
      phone: control,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = server.address() as AddressInfo;
    return (path: string) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { host: HOST } });
      closers.push(() => socket.terminate());
      const seen: { readonly call: PhoneLiveCall | null }[] = [];
      const frames: unknown[] = [];
      socket.on("message", (data: Buffer, binary) => {
        if (!binary) seen.push(JSON.parse(String(data)));
        frames.push(binary ? [...data] : JSON.parse(String(data)));
      });
      return { closing, frames, seen, socket };
    };
  }

  it("[ADR-0402] lists every call with what it cost, page by page, and shows the words of one", async () => {
    const { called, read } = await fixture();
    const first = await called("booked");
    const second = await called("booked");
    const summary = {
      direction: "placed",
      shop: "鮨みなと",
      number: "0335411151",
      state: "over",
      result: "booked",
      yen: 11,
    };
    expect(await read("phone.calls.read", { before: null })).toMatchObject({
      calls: [
        { callId: second, ...summary },
        { callId: first, ...summary },
      ],
      more: null,
    });
    expect(await read("phone.calls.read", { before: second })).toMatchObject({
      calls: [{ callId: first }],
      more: null,
    });
    expect(await read("phone.calls.read", { before: "id-unknown" })).toEqual({
      calls: [],
      more: null,
    });
    expect(await read("phone.call.read", { callId: first })).toMatchObject({
      number: "0335411151",
      asked: { bookingName: "ハヤシ", alsoTell: [{ what: "过敏", value: "虾" }] },
      tries: [
        {
          result: "booked",
          agreed: offer,
          said: [
            { speaker: "shop", words: "はい、鮨みなとです。", meaning: "您好，鮨みなと。" },
            { speaker: "himawari", words: "ありがとう ございます。", meaning: null },
          ],
        },
      ],
    });
    await expect(read("phone.call.read", { callId: "id-unknown" })).rejects.toThrow(
      "PHONE_CALL_NOT_FOUND",
    );
    expect(await read("phone.read")).toMatchObject({
      number: "050-0000-0000",
      paused: false,
      spentYen: 22,
      heldYen: 0,
      mostYenAMonth: 1_500,
      onAir: [],
      shopsRefusingAi: [],
    });
  });

  it("[ADR-0402] shows who called, even without a number, and the message in both languages", async () => {
    const { read, received } = await fixture();
    const words = "土曜日は駐車場が工事中です。";
    const shop = await received({
      number: SUSHI,
      shop: "鮨みなと",
      outcome: "left_message",
      said: [{ speaker: "shop", words, meaning: "周六停车场在施工。" }],
    });
    const hidden = await received({ number: null, shop: null, outcome: "voice_used_up", said: [] });
    const answering = await received({ number: SUSHI, shop: null, outcome: null, said: [] });
    expect(await read("phone.calls.read", { before: null })).toMatchObject({
      calls: [
        { callId: answering, shop: null, number: "0335411151", state: "calling", result: null },
        { callId: hidden, shop: null, number: null, result: "not_written" },
        { callId: shop, direction: "received", shop: "鮨みなと", result: "left_message", yen: 0 },
      ],
    });
    expect(await read("phone.call.read", { callId: shop })).toMatchObject({
      asked: null,
      tries: [
        {
          result: "left_message",
          talkedForSeconds: 32,
          agreed: null,
          said: [{ speaker: "shop", words, meaning: "周六停车场在施工。" }],
        },
      ],
    });
    expect(await read("phone.call.read", { callId: answering })).toMatchObject({ tries: [] });
  });

  it("[ADR-0402] turns the phone off, moves the monthly limit and forgets a shop's refusal", async () => {
    const { act, called, desk, read } = await fixture();
    await called("takes_no_ai");
    expect(await read("phone.read")).toMatchObject({
      shopsRefusingAi: [{ number: SUSHI, shownNumber: "0335411151", shop: "鮨みなと" }],
    });
    expect(await desk.check(plan)).toMatchObject({ kind: "takes_no_ai" });
    await act("phone.shop.allow", { number: SUSHI });
    await act("phone.limit.change", { mostYenAMonth: 20 });
    expect(await desk.check(plan)).toMatchObject({ kind: "ready", overMonth: true });
    await act("phone.change", { action: "pause" });
    expect(await desk.check(plan)).toEqual({ kind: "phone_off" });
    expect(await read("phone.read")).toMatchObject({
      paused: true,
      mostYenAMonth: 20,
      shopsRefusingAi: [],
    });
    await act("phone.change", { action: "resume" });
    expect(await read("phone.read")).toMatchObject({ paused: false });
  });

  it("[ADR-0402] shows the card before a call and dials with what the owner changed on it", async () => {
    const { act, desk, read } = await fixture();
    const callId = "phone-call-card";
    const windows = [
      { date: "2027-01-16", earliest: "18:00", latest: "19:30" },
      { date: "2027-01-17", earliest: "18:00", latest: "19:30" },
    ];
    const scoped = {
      ...plan,
      callAt: "2026-12-24T06:00:00.000Z",
      triesAllowed: 2,
      card: {
        ...plan.card,
        mayAgreeTo: { windows, fewestPeople: 2, mostPeople: 2, mostYenPerPerson: null },
      },
    };
    await desk.keepCard(
      callId,
      { plan: scoped, requestMeaning: "19 点，两位，能订吗？", callAtReason: "没到饭点" },
      "2026-12-24T07:00:00.000Z",
    );
    expect(await read("phone.card.read", { callId })).toMatchObject({
      revision: 1,
      shop: "鮨みなと",
      number: "0335411151",
      agreeTo: { times: windows, fewestPeople: 2 },
      opening: { meaning: expect.stringContaining("19 点，两位，能订吗？") },
      timeZone: "Asia/Tokyo",
      callAtReason: "没到饭点",
      tries: 2,
      mostYen: 22,
      monthYen: 0,
      overMonth: false,
    });
    const change = {
      callId,
      revision: 1,
      times: [{ date: "2027-01-16", earliest: "18:00", latest: "21:00" }],
      mostYenPerPerson: 10_000,
      alsoTell: [],
      callAt: null,
      tries: 1,
    };
    for (const wrong of [
      { times: [{ date: "2027-01-18", earliest: "18:00", latest: "21:00" }] },
      { times: [{ date: "2027-01-16", earliest: "21:00", latest: "18:00" }] },
      { times: [{ date: "2027-01-16", earliest: "六点", latest: "21:00" }] },
      { times: [] },
      { times: null },
      { callAt: "2026-12-24T02:00:00.000Z" },
      { tries: 99 },
    ])
      await expect(act("phone.card.change", { ...change, ...wrong })).rejects.toThrow(
        "PHONE_CARD_CHANGE_INVALID",
      );
    await act("phone.card.change", change);
    await expect(act("phone.card.change", change)).rejects.toThrow("PHONE_CARD_CHANGED_ELSEWHERE");
    expect(await read("phone.card.read", { callId })).toMatchObject({
      revision: 2,
      agreeTo: { times: change.times, mostYenPerPerson: 10_000 },
      alsoTell: [],
      callAt: null,
      callAtReason: null,
      tries: 1,
    });
    const agreed = (await desk.card(callId))?.draft.plan;
    if (!agreed) throw new Error("NO_CARD");
    await desk.setPaused(true);
    const later = { ...agreed, callAt: "2026-12-24T06:00:00.000Z" };
    expect((await desk.place(later, null, callId)).id).toBe(callId);
    expect((await desk.place(later, null, callId)).id).toBe(callId);
    expect((await read("phone.calls.read", { before: null })) as object).toMatchObject({
      calls: [{ callId, state: "waiting" }],
    });
    await expect(read("phone.card.read", { callId })).rejects.toThrow("PHONE_CARD_NOT_FOUND");
    await expect(act("phone.card.change", change)).rejects.toThrow("PHONE_CARD_NOT_FOUND");
  });

  it("[ADR-0402] throws away a card nobody answered once a week has passed", async () => {
    const { desk } = await fixture();
    const draft = { plan, requestMeaning: "能订吗？", callAtReason: null };
    await desk.keepCard("card-old", draft, "2026-12-16T03:00:00.000Z");
    await desk.keepCard("card-recent", draft, "2026-12-18T03:00:00.000Z");
    await desk.keepCard("card-new", draft, "2026-12-25T03:00:00.000Z");
    expect(await desk.card("card-old")).toBeUndefined();
    expect(await desk.card("card-recent")).toMatchObject({ revision: 1 });
  });

  it("[ADR-0402] follows a call on the phone, answers what the shop is waiting for, and hangs up", async () => {
    const { act, control, desk, failures, live, read, talks, told } = await fixture();
    let answered: boolean | undefined;
    talks.push(async (talk, signal) => {
      talk.onSaid([{ speaker: "shop", words: "二十時半なら空いています。" }]);
      await expect.poll(() => talk.owner.watching()).toBe(true);
      answered = await talk.owner.ask(
        { offer, shopSaid: "二十時半なら空いています。" },
        { mostMs: 20_000, signal },
      );
      if (!signal.aborted) await once(signal, "abort");
      return over("booked");
    });
    const { id } = await desk.place(plan, null);
    await expect.poll(() => live.calls().length).toBe(1);
    expect(await read("phone.read")).toMatchObject({ onAir: [{ callId: id, shop: "鮨みなと" }] });
    expect(await read("phone.calls.read", { before: null })).toMatchObject({
      calls: [{ callId: id, state: "calling", result: null }],
    });
    const { seen, socket } = (await gateway(control))(`/api/device/v1/phone/calls/${id}/live`);
    await expect.poll(() => seen.at(-1)?.call?.question).toBeTruthy();
    expect(seen.at(-1)?.call).toMatchObject({
      callId: id,
      stage: "talking",
      said: [{ speaker: "shop", words: "二十時半なら空いています。" }],
      question: { offer },
    });
    const { id: questionId } = seen.at(-1)?.call?.question as { readonly id: string };
    await act("phone.call.answer", { callId: id, questionId, yes: true });
    await expect.poll(() => answered).toBe(true);
    await expect(act("phone.call.answer", { callId: id, questionId, yes: false })).rejects.toThrow(
      "PHONE_QUESTION_IS_OVER",
    );
    expect((await act("phone.call.stop", { callId: id })).resultRef).toContain("stopped");
    await expect.poll(() => seen.at(-1)).toEqual({ type: "call", call: null });
    await expect.poll(() => told).toEqual([id]);
    expect((await act("phone.call.stop", { callId: id })).resultRef).toContain("already_over");
    socket.close();
    expect(failures).toEqual([]);
  });

  it("[ADR-0402] carries sound, typed words and the owner's own voice between the phone and the call", async () => {
    const { control, live } = await fixture();
    const call = live.begin("call-1", "鮨みなと");
    const told: string[] = [];
    call.onControls({
      write: (note) => told.push(note),
      takeOver: () => told.push("take over"),
      handBack: () => told.push("hand back"),
      ownerSound: (pcm) => told.push(`mic ${pcm.byteLength}`),
    });
    const open = await gateway(control);
    const { frames, socket } = open("/api/device/v1/phone/calls/call-1/live");
    await once(socket, "open");
    call.sounds.sound("shop", new Uint8Array([1, 2]));
    socket.send(JSON.stringify({ type: "listen", on: true }));
    socket.send(JSON.stringify({ type: "write", note: " 问有没有\n停车场 " }));
    socket.send(new Uint8Array(6));
    socket.send(JSON.stringify({ type: "take_over", on: true }));
    socket.send(new Uint8Array(4));
    await expect.poll(() => told).toEqual(["问有没有 停车场", "take over", "mic 4"]);
    call.sounds.sound("shop", new Uint8Array([3, 4]));
    call.sounds.sound("himawari", new Uint8Array([5, 6]));
    call.sounds.hush();
    await expect.poll(() => frames.slice(1)).toEqual([[0, 3, 4], [1, 5, 6], { type: "hush" }]);
    const closed = once(socket, "close");
    socket.send(JSON.stringify({ type: "write", note: " " }));
    expect((await closed)[0]).toBe(1007);
    await expect.poll(() => told.at(-1)).toBe("hand back");
  });

  it("REVERSE: nobody counts as watching once the phone lets go, and strangers see and change nothing", async () => {
    const { actPastTheGateway, control, live, read } = await fixture();
    const { owner } = live.begin("call-1", "鮨みなと");
    const open = await gateway(control);
    const { socket } = open("/api/device/v1/phone/calls/call-1/live");
    await expect.poll(() => owner.watching()).toBe(true);
    socket.terminate();
    await expect.poll(() => owner.watching()).toBe(false);
    const refused = async (socket: WebSocket) => {
      socket.on("error", () => undefined);
      const [, response] = await once(socket, "unexpected-response");
      return (response as { readonly statusCode: number }).statusCode;
    };
    const stranger = await gateway(control, neighbour.ownerId);
    expect(await refused(stranger("/api/device/v1/phone/calls/call-1/live").socket)).toBe(404);
    expect(await refused(open("/api/device/v1/phone/calls/call-1/live?x=1").socket)).toBe(400);
    expect(owner.watching()).toBe(false);
    await expect(
      actPastTheGateway("phone.change", { action: "pause" }, { scope: neighbour }),
    ).rejects.toThrow("PHONE_OWNER_REQUIRED");
    await expect(
      actPastTheGateway(
        "phone.change",
        { action: "pause" },
        { actor: { actorType: "system", actorId: "agent-service" } },
      ),
    ).rejects.toThrow("PHONE_OWNER_REQUIRED");
    expect(await read("phone.read")).toMatchObject({ paused: false });
  });
});
