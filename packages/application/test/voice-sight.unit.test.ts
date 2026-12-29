import { describe, expect, it } from "vitest";
import type {
  CallPicture,
  PictureGlanceRequest,
  VoiceSightKind,
  VoiceSightQuestion,
} from "../src/index.js";
import { CallView, VoiceSight } from "../src/index.js";

const KEEP_MS = 5_000;

function pictureAt(takenAtMs: number): CallPicture {
  return {
    mimeType: "image/jpeg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, takenAtMs % 256]),
    takenAtMs,
    width: 1080,
    height: 1920,
    scale: 0.5,
    orientation: "up",
    covered: [],
  };
}

function viewAt(clock: { at: number }) {
  return new CallView({ keepMs: KEEP_MS, keepPictures: 4, now: () => clock.at });
}

const taken = (pictures: readonly CallPicture[]) => pictures.map(({ takenAtMs }) => takenAtMs);

describe("the pictures of a call live only in memory", () => {
  it("[ADR-0401-D11] keeps the last few seconds and never more than it was told to", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    for (const at of [0, 1_000, 2_000, 3_000, 4_000, 6_500]) {
      clock.at = at;
      view.show(pictureAt(at));
    }

    expect(taken(view.latest(4))).toEqual([2_000, 3_000, 4_000, 6_500]);
    clock.at = 8_500;
    expect(taken(view.latest(4))).toEqual([4_000, 6_500]);
  });

  it("[ADR-0401-D4] still sees a scene that does not move, because the phone says nothing changed", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    for (clock.at = 4_000; clock.at <= 40_000; clock.at += 4_000) view.unchanged();

    expect(taken(view.latest(4))).toEqual([1]);
  });

  it("[ADR-0401-D3] sees nothing once the owner turns the picture off or the phone goes quiet", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    clock.at = KEEP_MS + 1;
    view.unchanged();
    expect(view.latest(4)).toEqual([]);

    view.show(pictureAt(2));
    view.close();
    view.unchanged();
    expect(view.latest(4)).toEqual([]);
  });

  it("[ADR-0401-D14] drops pictures that arrive late", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(100));
    view.show(pictureAt(300));
    view.show(pictureAt(200));

    expect(taken(view.latest(4))).toEqual([100, 300]);
  });
});

const QUESTION: VoiceSightQuestion = {
  owner: { text: "这个写的什么", alsoHeard: [] },
  before: [],
};

const WORDS = { needsThought: "这个我还答不准。", lookFailed: "没看成，再问一次。" };

function sightFor(options: {
  readonly kind: VoiceSightKind | Error;
  readonly eye?: string | Error;
  readonly describer?: string | Error;
}) {
  const view = viewAt({ at: 0 });
  for (const at of [1, 2, 3]) view.show(pictureAt(at));
  const looked: { by: string; pictures: number[] }[] = [];
  const signals = new Map<string, AbortSignal>();
  const failures: string[] = [];
  const looker = (by: string, says: string | Error) => ({
    async look(request: PictureGlanceRequest, signal: AbortSignal) {
      signals.set(by, signal);
      looked.push({ by, pictures: taken(request.pictures as readonly CallPicture[]) });
      await Promise.resolve();
      if (says instanceof Error) throw says;
      return { text: says, cut: false, costMicros: 1, inputTokens: 1, outputTokens: 1 };
    },
  });
  const sight = new VoiceSight({
    view,
    judge: {
      async kindOf() {
        if (options.kind instanceof Error) throw options.kind;
        return options.kind;
      },
    },
    eye: looker("eye", options.eye ?? "写着每天三次。"),
    describer: looker("describer", options.describer ?? "单子上是周三下午两点。"),
    glancePictures: 1,
    words: WORDS,
    onFailure: (stage) => failures.push(stage),
  });
  const look = async () => {
    const found = await sight.look(QUESTION);
    if (found?.kind === "answered") return { kind: found.kind, text: await found.text };
    if (found?.kind === "act") return { kind: found.kind, seen: await found.seen };
    return found;
  };
  return { sight, look, looked, signals, failures };
}

describe("who looks, by what was asked", () => {
  it("[ADR-0401-D5] lets the quick eye answer what one look can answer, from the newest picture", async () => {
    const { look, looked } = sightFor({ kind: "glance" });

    expect(await look()).toEqual({ kind: "answered", text: "写着每天三次。" });
    expect(looked).toEqual([{ by: "eye", pictures: [3] }]);
  });

  it("[ADR-0401-D5] says it cannot answer yet when thought is needed, and never passes on the quick guess", async () => {
    const { look, looked, signals } = sightFor({ kind: "think" });

    expect(await look()).toEqual({ kind: "answered", text: WORDS.needsThought });
    expect(looked.map(({ by }) => by)).toEqual(["eye"]);
    expect(signals.get("eye")?.aborted).toBe(true);
  });

  it("[ADR-0401-D5] hands work over together with what is on the picture", async () => {
    const { look, signals } = sightFor({ kind: "act" });

    expect(await look()).toEqual({ kind: "act", seen: "单子上是周三下午两点。" });
    expect(signals.get("eye")?.aborted).toBe(true);
  });

  it("[ADR-0401-D5] leaves talk that is not about the picture alone", async () => {
    const { look, looked } = sightFor({ kind: "elsewhere" });

    expect(await look()).toEqual({ kind: "elsewhere" });
    expect(looked.map(({ by }) => by)).toEqual(["eye"]);
  });

  it("says so when the look itself failed, and still hands work over when the judge or the look failed", async () => {
    const down = new Error("DOWN");
    const eyeDown = sightFor({ kind: "glance", eye: down });
    expect(await eyeDown.look()).toEqual({ kind: "answered", text: WORDS.lookFailed });
    expect(eyeDown.failures).toEqual(["glance"]);

    const describerDown = sightFor({ kind: "act", describer: down });
    expect(await describerDown.look()).toEqual({ kind: "act", seen: null });
    expect(describerDown.failures).toEqual(["describe"]);

    const judgeDown = sightFor({ kind: down });
    expect(await judgeDown.look()).toEqual({ kind: "act", seen: "单子上是周三下午两点。" });
    expect(judgeDown.failures).toEqual(["kind"]);
  });

  it("[ADR-0401-D3] looks at nothing without a picture or after the call ended", async () => {
    const { sight, look, failures } = sightFor({ kind: "glance" });
    const looking = look();
    sight.stop();

    expect(await looking).toEqual({ kind: "elsewhere" });
    expect(failures).toEqual([]);
    expect(sight.look(QUESTION)).toBeNull();
  });
});
