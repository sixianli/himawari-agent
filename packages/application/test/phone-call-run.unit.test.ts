import { PHONE_ASK_OWNER_FIRST, PHONE_LEADS } from "@himawari-agent/prompt-catalog";
import { describe, expect, it, vi } from "vitest";
import {
  type PhoneCallCard,
  type PhoneCallStage,
  type PhoneFrontHandlers,
  type PhoneFrontPort,
  type PhoneLineHandlers,
  type PhoneLinePort,
  runPhoneCall,
} from "../src/index.js";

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

const pace = {
  waitAfterShopMs: 0,
  waitAfterOverlapMs: 0,
  shopTakesOverMs: 600,
  firstWordsMs: 0,
  silenceMs: 60_000,
  asksStillThere: 1,
  ownerAnswersWithinMs: 20_000,
  lastWordsMs: 10,
};

function placed(options: { readonly openFront?: PhoneFrontPort["open"] } = {}) {
  const stages: PhoneCallStage[] = [];
  const happened: string[] = [];
  const failures: unknown[] = [];
  const calledOff = new AbortController();
  let phrases: readonly string[] = [];
  let front: PhoneFrontHandlers | null = null;
  let line: PhoneLineHandlers | null = null;
  const lines: PhoneLinePort = {
    dial: async ({ number }, handlers) => {
      happened.push(`dialed ${number}`);
      line = handlers;
      return {
        play: async () => ({ part: 1, whole: true }),
        stop: () => undefined,
        hangUp: () => {
          happened.push("hung up");
          handlers.ended("hung_up");
        },
      };
    },
  };
  const report = runPhoneCall(
    {
      fronts: {
        open:
          options.openFront ??
          (async (call, handlers) => {
            phrases = call.phrases;
            front = handlers;
            return {
              say: async (words) => {
                happened.push(words);
                return { heard: words, whole: true };
              },
              stop: () => undefined,
              hangUp: () => happened.push("hung up"),
              useLine: () => undefined,
              shopSound: () => happened.push("sound"),
              close: () => happened.push("machine closed"),
            };
          }),
      },
      lines,
      model: { next: async () => Promise.reject(new Error("MODEL_NOT_NEEDED")) },
      judge: {
        line: async () => Promise.reject(new Error("JUDGE_NOT_NEEDED")),
        confirmation: async () => Promise.reject(new Error("JUDGE_NOT_NEEDED")),
      },
      pace,
      onFailure: (error) => failures.push(error),
    },
    {
      callId: "call-1",
      number: "0312345678",
      card,
      signal: calledOff.signal,
      onStage: (stage) => stages.push(stage),
    },
  );
  const dialing = async () => {
    await vi.waitFor(() => expect(line).not.toBeNull());
    return line as unknown as PhoneLineHandlers;
  };
  return {
    report,
    dialing,
    calledOff,
    stages,
    happened,
    failures,
    phrases: () => phrases,
    front: () => front as unknown as PhoneFrontHandlers,
  };
}

describe("[ADR-0402] one phone call from the owner's yes to the hang-up", () => {
  it("dials only after the machine is ready, and sends it no sound before the shop picks up", async () => {
    const call = placed();
    const line = await call.dialing();
    expect(call.phrases()).toEqual(expect.arrayContaining([...PHONE_LEADS]));
    line.sound(new Uint8Array(2));
    line.ringing();
    expect(call.happened).toEqual(["dialed 0312345678"]);
    line.pickedUp();
    line.sound(new Uint8Array(2));
    await vi.waitFor(() => expect(call.happened.at(-1)).toContain("AIの電話係です"));
    expect(call.happened).toContain("sound");
    line.ended("hung_up");
    expect(await call.report).toMatchObject({
      answered: true,
      over: { endedBy: "shop", result: { outcome: "nothing_agreed" } },
    });
    expect(call.stages).toEqual(["getting_ready", "dialing", "ringing", "talking"]);
    expect(call.happened.at(-1)).toBe("machine closed");
  });

  it("never dials when the machine cannot be opened, or when the owner calls it off first", async () => {
    const broken = placed({ openFront: async () => Promise.reject(new Error("NO_GPU")) });
    expect(await broken.report).toEqual({ answered: false, why: "not_ready" });
    expect(broken.failures).toEqual([new Error("NO_GPU")]);
    expect(broken.happened).toEqual([]);
    const stopped = placed();
    stopped.calledOff.abort();
    expect(await stopped.report).toEqual({ answered: false, why: "called_off" });
    expect(stopped.happened).toEqual(["machine closed"]);
  });

  it.each(["busy", "no_answer", "refused"] as const)("reports %s as it is", async (why) => {
    const call = placed();
    (await call.dialing()).ended(why);
    expect(await call.report).toEqual({ answered: false, why });
    expect(call.happened.at(-1)).toBe("machine closed");
  });

  it("stops ringing when the owner calls it off or the machine is lost", async () => {
    const stopped = placed();
    await stopped.dialing();
    await Promise.resolve();
    stopped.calledOff.abort();
    expect(await stopped.report).toEqual({ answered: false, why: "called_off" });
    expect(stopped.happened).toContain("hung up");
    const lost = placed();
    await lost.dialing();
    await Promise.resolve();
    lost.front().gone();
    expect(await lost.report).toEqual({ answered: false, why: "not_ready" });
    expect(lost.happened).toContain("hung up");
  });

  it("apologises before hanging up when the owner ends it in the middle of the talk", async () => {
    const call = placed();
    (await call.dialing()).pickedUp();
    await vi.waitFor(() => expect(call.happened.at(-1)).toContain("AIの電話係です"));
    call.calledOff.abort();
    expect(await call.report).toMatchObject({ answered: true, over: { endedBy: "himawari" } });
    expect(call.happened.slice(-3)).toEqual([
      PHONE_ASK_OWNER_FIRST.text,
      "hung up",
      "machine closed",
    ]);
  });
});
