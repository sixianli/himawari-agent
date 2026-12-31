import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  JudgmentPort,
  PhoneCaller,
  PhoneCallerHandlers,
  PhoneConfiguration,
  PhoneLineHandlers,
  PhoneTalkModelPort,
  ProductConfiguration,
  RuntimeToolInvocation,
  VoiceFrontHostPort,
} from "@himawari-agent/application";
import { VoiceFrontLines } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  createProductionPhone,
  phoneMonth,
  phonePageText,
} from "../../apps/agent-service/src/production-phone.ts";
import { toolsThatCount } from "../../apps/agent-service/src/production-phone-practice.ts";
import { scope, usePhoneCallStore } from "./phone-calls.fixture.ts";

const NOW = "2026-12-24T03:00:00.000Z";
const openStore = usePhoneCallStore();
const closers: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const MACHINE = {
  gpu: "L4",
  cpu: 4,
  memoryMiB: 24_576,
  regionMultiplier: 1,
  idleSeconds: 2,
};
const JUDGE = { modelRef: "judge", minConfidence: 900, timeoutMs: 1_000 };

const configuration = {
  ...scope,
  publicOrigin: "https://himawari.example",
  secretReferences: [
    { ref: "voice-front", version: "v1", purpose: "voice-front-host", scope: "agent" },
    { ref: "phone-line", version: "v1", purpose: "phone-line", scope: "agent" },
  ],
  runPolicy: {
    publicFetch: {},
    phone: {
      number: "+815012345678",
      country: "JP",
      timeZone: "Asia/Tokyo",
      rates: { FIXED_LINE: { yenHundredths: 1_056, everySeconds: 180 } },
      mostYenAMonth: 1_500,
      mostMinutesACall: 5,
      lateByMostMinutes: 60,
      talkModelRef: "talker",
      translateModelRef: "translator",
      line: {
        url: "http://127.0.0.1:1",
        user: "himawari",
        secretRef: "phone-line",
        endpoint: "PJSIP/{number}@line",
        ringSeconds: 30,
        incomingApp: "himawari-incoming",
      },
      front: {
        app: "himawari-phone-front",
        className: "PhoneFront",
        method: "serve",
        secretRef: "voice-front",
        monthlyCreditMicros: 10_000_000,
        waitSeconds: 10,
        machines: [MACHINE],
      },
    },
  },
} as unknown as ProductConfiguration;

const NUMBER = "+81335411151";
const ASKED = {
  shop: "鮨みなと",
  number: "03-3541-1151",
  number_page: "https://sushi.example/",
  purpose: "周六晚上两位",
  errand: "土曜の夜に二名で予約",
  opening_request: "土曜の十九時から二名で予約できますか。",
  opening_request_meaning: "周六 19 点，两位，能订吗？",
  may_agree_to: {
    windows: [{ date: "2026-12-26", earliest: "18:00", latest: "19:30" }],
    fewest_people: 2,
    most_people: 2,
    most_yen_per_person: null,
  },
  on_behalf_of: "林",
  booking_name: "ハヤシ",
  call_at_reason: "没到饭点",
};

async function setup({
  spent = { meteredMicros: 0, billedMicros: 0 },
  onPage = ASKED.number,
  practice = false,
} = {}) {
  const frontLines = new VoiceFrontLines();
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const line = frontLines.claim(request.headers.authorization);
    if (!line) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (connection) => {
      connection.on("message", (data, binary) =>
        line.received(binary ? (data as Buffer) : data.toString()),
      );
      connection.on("close", () => line.disconnected());
      line.connected({ send: (frame) => connection.send(frame), close: () => connection.close() });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const said: string[] = [];
  const listened: Buffer[] = [];
  let message: readonly string[] = [];
  const asked: { url: string; className: string }[] = [];
  let machine: WebSocket | null = null;
  const host: VoiceFrontHostPort = {
    start: async ({ url, className, ticket }) => {
      asked.push({ url, className });
      const dialed = new WebSocket(
        `ws://127.0.0.1:${(server.address() as AddressInfo).port}/voice/front`,
        { headers: { authorization: `Bearer ${ticket}` } },
      );
      machine = dialed;
      dialed.on("open", () => dialed.send(JSON.stringify({ type: "machine", ...MACHINE })));
      dialed.on("message", (data, binary) => {
        if (binary) {
          listened.push(data as Buffer);
          return;
        }
        const { type, id, words } = JSON.parse(data.toString());
        if (type === "finish") {
          for (const heard of message)
            dialed.send(JSON.stringify({ type: "words", words: heard, sure: true }));
          dialed.send(JSON.stringify({ type: "finished" }));
        }
        if (type !== "say") return;
        said.push(words);
        dialed.send(JSON.stringify({ type: "speech", id }));
        dialed.send(Buffer.from(words));
      });
      return {
        over: new Promise<void>((resolve) => dialed.once("close", () => resolve())),
        stop: async () => dialed.terminate(),
      };
    },
    spending: async () => spent,
    hourlyMicros: async () => 1_000_000,
  };
  const dialed: string[] = [];
  let take: ((caller: PhoneCaller) => void) | null = null;
  let line: PhoneLineHandlers | null = null;
  const lines = {
    hangUpLeftOver: async () => 0,
    takeCalls: (taking: (caller: PhoneCaller) => void) => {
      take = taking;
      return () => {
        take = null;
      };
    },
    dial: async ({ number }: { readonly number: string }, handlers: PhoneLineHandlers) => {
      dialed.push(number);
      line = handlers;
      setTimeout(() => {
        handlers.ringing();
        handlers.pickedUp();
      }, 1);
      return {
        play: async () => ({ part: 1, whole: true }),
        stop: () => undefined,
        hangUp: () => handlers.ended("hung_up"),
      };
    },
  };
  const talked: string[] = [];
  const phoneTalk = ({ modelRef }: { readonly modelRef: string }): PhoneTalkModelPort => ({
    next: async ({ messages }, _signal, soFar) => {
      if (modelRef === "translator") return "中文意思";
      talked.push(messages.at(-1)?.content ?? "");
      const reply = JSON.stringify({
        lead: null,
        commit: null,
        say: "承知しました。またお電話します。失礼いたします。",
        end: "nothing_agreed",
      });
      soFar(reply);
      return reply;
    },
  });
  const judge = {
    settings: () => JUDGE,
    judge: async ({ choices }: { readonly choices: readonly string[] }) => ({
      verdict: choices[0],
      confidence: 990,
    }),
  } as unknown as JudgmentPort;
  const { store, payloads, protector } = await openStore(() => NOW);
  const failures: string[] = [];
  const checkModel = vi.fn(async () => undefined);
  const { phone: settings } = configuration.runPolicy as {
    readonly phone: PhoneConfiguration;
  };
  const phone = createProductionPhone({
    configuration: practice
      ? ({
          ...configuration,
          runPolicy: {
            ...configuration.runPolicy,
            phone: { ...settings, line: { ...settings.line, endpoint: "PJSIP/practice" } },
          },
        } as ProductConfiguration)
      : configuration,
    resolveSecret: async () => "secret",
    store,
    payloads,
    protector,
    judge,
    models: { phoneTalk, checkModel },
    hostWeb: {
      execute: async () => ({
        ok: true,
        code: null,
        output: JSON.stringify({ markdown: `ご予約は TEL ${onPage}` }),
      }),
    },
    frontLines,
    ownerTimeZone: () => "Asia/Tokyo",
    clock: { now: () => NOW },
    onFailure: (step, error) => failures.push(`${step}: ${String(error)}`),
    parts: { host, lines },
  });
  if (!phone) throw new Error("PHONE_NOT_CONFIGURED");
  const told: string[] = [];
  phone.results.attach({
    submit: async ({ summary }: { readonly summary: string }) => {
      told.push(summary);
      return { accepted: true };
    },
  } as never);
  await phone.open();
  closers.push(() => phone.close());
  if (spent.billedMicros === 0 && spent.meteredMicros === 0)
    await vi.waitFor(() => expect(said).toHaveLength(2));
  const recorded = said.splice(0);
  asked.length = 0;
  listened.length = 0;
  const calls = (number: string | null, words: readonly string[]) => {
    message = words;
    const played: string[] = [];
    const talks: { line: PhoneCallerHandlers | null } = { line: null };
    let gone: (how: string) => void = () => undefined;
    const over = new Promise<string>((resolve) => {
      gone = resolve;
    });
    take?.({
      number,
      turnAway: async () => gone("turned away"),
      answer: async (handlers) => {
        talks.line = handlers;
        return {
          play: async (pcm) => {
            played.push(Buffer.from(pcm).toString());
            return { part: 1, whole: true };
          },
          stop: () => undefined,
          hangUp: () => {
            handlers.ended();
            gone("hung up");
          },
        };
      },
    });
    return {
      played,
      over,
      greeted: async () => {
        await vi.waitFor(() => expect(played).toHaveLength(1));
        return talks.line as PhoneCallerHandlers;
      },
    };
  };
  const cards: string[] = [];
  const place = () =>
    phone.tool.place(
      {
        runId: "run-1",
        toolCallId: "call-1",
        arguments: ASKED,
      } as unknown as RuntimeToolInvocation,
      {
        authorize: async ({ preview }) => {
          cards.push(preview);
        },
      },
    );
  return {
    calls,
    cards,
    phone,
    listened,
    recorded,
    store,
    place,
    failures,
    told,
    dialed,
    asked,
    said,
    talked,
    checkModel,
    shopSays: (words: string) => {
      line?.sound(Buffer.alloc(320));
      machine?.send(JSON.stringify({ type: "talking" }));
      machine?.send(JSON.stringify({ type: "quiet" }));
      machine?.send(JSON.stringify({ type: "words", words, sure: true }));
    },
  };
}

describe("the phone as the production service puts it together", () => {
  it("[ADR-0402] starts the machine, dials, talks, hangs up and tells the chat what came of it", async () => {
    const { place, failures, told, dialed, asked, said, talked, checkModel, shopSays } =
      await setup();
    expect(await place()).toMatchObject({ status: "placed" });
    await vi.waitFor(() => expect(said.at(-1)).toContain(ASKED.opening_request), {
      timeout: 6_000,
    });
    expect(checkModel).toHaveBeenCalledWith("talker");
    expect(asked).toEqual([
      { url: "wss://himawari.example/api/device/v1/voice/front", className: "PhoneFront" },
    ]);
    expect(dialed).toEqual([NUMBER]);
    shopSays("あいにく満席です。");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 6_000 });
    expect(talked[0]).toContain("あいにく満席です。");
    expect(told[0]).toContain("鮨みなと");
    expect(told[0]).toContain("あいにく満席です。");
    expect(failures).toEqual([]);
  }, 15_000);

  it("[ADR-0402] a practice call says so on the card, on the page and in the chat, and keeps the mark from the shop", async () => {
    const { place, cards, phone, told, said, talked, failures, shopSays } = await setup({
      practice: true,
    });
    expect(await place()).toMatchObject({
      status: "placed",
      practice: expect.stringContaining("什么也没有订下"),
    });
    expect(cards[0]).toContain("不会打给店家");
    expect(
      await phone.control.query({ schemaVersion: "2", type: "phone.read", payload: {} } as never),
    ).toMatchObject({ payload: { number: "只练习，还没有号码" } });
    await vi.waitFor(() => expect(said.at(-1)).toContain(ASKED.opening_request), {
      timeout: 6_000,
    });
    shopSays("あいにく満席です。");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 6_000 });
    expect(told[0]).toContain("打给 鮨みなと（练习）\n这是练习电话");
    expect(talked.join()).not.toContain("练习");
    expect(failures).toEqual([]);
  }, 15_000);

  it("[ADR-0402] does not count practice as being able to phone a shop", () => {
    const tools = [
      { name: "phone_call_place" },
      { name: "phone_call_stop" },
      { name: "web_fetch" },
    ];
    expect(toolsThatCount(tools, "PJSIP/practice")).toEqual([{ name: "web_fetch" }]);
    expect(toolsThatCount(tools, "PJSIP/{number}@line")).toEqual(tools);
    expect(toolsThatCount(tools, undefined)).toEqual(tools);
  });

  it("[ADR-0402] a real call never carries the practice mark", async () => {
    const { place, cards, phone, told, said, shopSays } = await setup();
    expect(await place()).not.toHaveProperty("practice");
    expect(
      await phone.control.query({ schemaVersion: "2", type: "phone.read", payload: {} } as never),
    ).toMatchObject({ payload: { number: "050-1234-5678" } });
    await vi.waitFor(() => expect(said.at(-1)).toContain(ASKED.opening_request), {
      timeout: 6_000,
    });
    shopSays("あいにく満席です。");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 6_000 });
    expect([...cards, ...told].join()).not.toContain("练习");
  }, 15_000);

  it("[ADR-0402] answers a stranger with a recording that gives nothing away and passes the message on", async () => {
    const { calls, recorded, asked, listened, told, failures } = await setup();
    expect(recorded.join()).not.toContain("林");
    const call = calls("0312345678", ["駅前の不動産です。", "ご案内のお電話でした。"]);
    const caller = await call.greeted();
    expect(call.played[0]).toBe(recorded[0]);
    expect(asked).toEqual([]);
    caller.talking();
    caller.sound(Buffer.from("voice"));
    caller.quiet();
    expect(await call.over).toBe("hung up");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 6_000 });
    expect(asked).toHaveLength(1);
    expect(Buffer.concat(listened).toString()).toBe("voice");
    expect(call.played).toEqual(recorded);
    expect(told[0]).toContain("+81312345678");
    expect(told[0]).toContain("对方：駅前の不動産です。ご案内のお電話でした。");
    expect(failures).toEqual([]);
  });

  it("[ADR-0402] knows the shop that calls back, says whose assistant it is and thanks it once it is quiet", async () => {
    const { calls, place, recorded, told, dialed, shopSays, said, store, failures } = await setup();
    await place();
    await vi.waitFor(() => expect(said.at(-1)).toContain(ASKED.opening_request), {
      timeout: 6_000,
    });
    shopSays("あいにく満席です。");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 6_000 });
    const [first] = await store.list({ ...scope, before: null, limit: 5 });
    const call = calls("03-3541-1151", ["土曜日は駐車場が工事中です。"]);
    const caller = await call.greeted();
    expect(call.played[0]).toContain("林のAIの電話係です。");
    caller.talking();
    caller.sound(Buffer.from("voice"));
    expect(await call.over).toBe("hung up");
    expect(call.played[1]).toBe(recorded[1]);
    await vi.waitFor(() => expect(told).toHaveLength(2), { timeout: 6_000 });
    expect(told[1]).toContain(`鮨みなと 打回来了（${NUMBER}），上次打给它的是电话 ${first?.id}`);
    expect(told[1]).toContain("鮨みなと：土曜日は駐車場が工事中です。");
    expect(dialed).toEqual([NUMBER]);
    const received = (await store.list({ ...scope, before: null, limit: 5 })).filter(
      ({ direction }) => direction === "received",
    );
    expect(received).toMatchObject([{ yenHundredths: 0, tries: 1, progress: { kind: "over" } }]);
    expect(failures).toEqual([]);
  }, 20_000);

  it("[ADR-0402] keeps a silent stranger out of the chat and turns everybody away while the phone is off", async () => {
    const { calls, told, asked, store, failures } = await setup();
    const silent = calls(null, []);
    (await silent.greeted()).ended();
    await vi.waitFor(async () =>
      expect(await store.list({ ...scope, before: null, limit: 5 })).toMatchObject([
        { direction: "received", progress: { kind: "over" } },
      ]),
    );
    await vi.waitFor(async () =>
      expect(await store.listUntold({ ...scope, limit: 5 })).toEqual([]),
    );
    await store.setPaused({ ...scope, paused: true, now: NOW });
    const off = calls("0312345678", ["もしもし"]);
    expect(await off.over).toBe("turned away");
    expect(off.played).toEqual([]);
    expect([told, asked, failures]).toEqual([[], [], []]);
  });

  it.each([
    { name: "is used up", spent: { meteredMicros: 9_990_000, billedMicros: 0 } },
    { name: "is over and Andy pays himself", spent: { meteredMicros: 0, billedMicros: 1 } },
  ])(
    "[ADR-0402] neither rents a machine nor dials when the free credit $name",
    async ({ spent }) => {
      const { place, told, dialed, asked, failures } = await setup({ spent });
      expect(await place()).toMatchObject({ status: "placed" });
      await vi.waitFor(() => expect(told).toHaveLength(1));
      expect(told[0]).toContain("语音额度用完了");
      expect([asked, dialed, failures]).toEqual([[], [], []]);
    },
  );

  it("[ADR-0402] dials nothing when the page does not carry the number", async () => {
    const { place, dialed, asked } = await setup({ onPage: "03-0000-0000" });
    expect(await place()).toEqual({ status: "number_not_on_page" });
    expect([asked, dialed]).toEqual([[], []]);
  });

  it("stays away when the settings have no phone", async () => {
    const { store, payloads, protector } = await openStore(() => NOW);
    expect(
      createProductionPhone({
        configuration: { ...configuration, runPolicy: {} } as never,
        resolveSecret: async () => "secret",
        store,
        payloads,
        protector,
        judge: undefined,
        models: { checkModel: async () => undefined },
        hostWeb: undefined,
        frontLines: new VoiceFrontLines(),
        ownerTimeZone: () => "Asia/Tokyo",
        clock: { now: () => NOW },
        onFailure: () => undefined,
      }),
    ).toBeNull();
  });

  it("counts a month from midnight where the bill is made up", () => {
    expect(phoneMonth("2026-12-31T14:59:00.000Z", "Asia/Tokyo")).toEqual({
      from: "2026-11-30T15:00:00.000Z",
      to: "2026-12-31T15:00:00.000Z",
    });
    expect(phoneMonth("2026-12-31T15:00:00.000Z", "Asia/Tokyo")).toEqual({
      from: "2026-12-31T15:00:00.000Z",
      to: "2027-01-31T15:00:00.000Z",
    });
  });

  it("reads a long page to its end before saying a number is not on it", async () => {
    const pages = ["前半", "TEL 03-3541-1151"];
    const offsets: unknown[] = [];
    const read = phonePageText(
      {
        execute: async ({ arguments: { offset } }) => {
          offsets.push(offset);
          const index = Number(offset);
          return {
            ok: true,
            code: null,
            output: JSON.stringify({
              markdown: pages[index],
              ...(index === 0 ? { nextOffset: 1 } : {}),
            }),
          };
        },
      },
      { runPolicy: { publicFetch: {} }, secretReferences: [] } as never,
    );
    expect(await read("https://sushi.example/", new AbortController().signal)).toBe(pages.join(""));
    expect(offsets).toEqual([0, 1]);
    const refused = phonePageText(
      { execute: async () => ({ ok: false, code: "WEB_FETCH_UNREACHABLE", output: "{}" }) },
      { runPolicy: { publicFetch: {} }, secretReferences: [] } as never,
    );
    expect(await refused("https://sushi.example/", new AbortController().signal)).toBeNull();
  });
});
