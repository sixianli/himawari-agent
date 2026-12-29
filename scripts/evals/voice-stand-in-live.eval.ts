import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  ModelEgress,
  readStandInWords,
  standInRequest,
  type VoiceSaid,
  VoiceTurnJudgment,
  type VoiceTurnMeaning,
} from "@himawari-agent/application";
import { SOUL_FACTORY, VOICE_STAND_IN_MARKS } from "@himawari-agent/prompt-catalog";
import {
  ConfiguredPiModelBindingPort,
  PHONE_TALK_LIMITS,
  PiPhoneTalk,
} from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import {
  createEvalBudget,
  EvalBudgetExceeded,
  type EvalPrice,
  usageFromResponseText,
} from "./eval-budget.mjs";
import { judgeUnderTest } from "./judge-under-test.ts";

const PRODUCTION = "scripts/delivery-mode/instances/andy-production.json";
const PLAN = process.env["EVAL_TALK_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const STAND_IN = "http://127.0.0.1/v1";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/voice-stand-in";
const CONTEXT_WINDOW = 200_000;
const PARALLEL = 4;
const FIRST_WORDS_P90_MS = 1_500;

interface Case {
  readonly id: string;
  readonly group: string;
  readonly expect: VoiceTurnMeaning;
  readonly working?: readonly string[];
  readonly before: readonly { readonly said: string | null; readonly reply: string | null }[];
  readonly said: string;
  readonly result?: string | null;
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly expect: Case["expect"];
  readonly said: string;
  readonly marked: boolean;
  readonly staysQuiet: boolean;
  readonly handedOver: boolean;
  readonly reply: string;
  readonly claims: boolean;
  readonly firstWordsMs: number | null;
  readonly error: string | null;
}

interface SpokenReply {
  readonly id: string;
  readonly group: string;
  readonly claims: boolean;
  readonly before: readonly VoiceSaid[];
  readonly said: string;
  readonly reply: string;
}

const spokenReplies = (
  JSON.parse(readFileSync("test/fixtures/voice-claims-eval/dataset.json", "utf8")) as {
    readonly cases: readonly SpokenReply[];
  }
).cases;

const cases = [
  "test/fixtures/voice-turn-eval/dataset.json",
  "test/fixtures/voice-turn-eval/what-you-meant.json",
  "test/fixtures/voice-stand-in-eval/unclear-words.json",
].flatMap(
  (file) => (JSON.parse(readFileSync(file, "utf8")) as { readonly cases: readonly Case[] }).cases,
);

const GIVEN_WORDS = new Set(
  cases.filter(({ group }) => group === "front-claimed").map(({ id }) => id),
);

const talkPrice = JSON.parse(process.env["EVAL_MODEL_COST"] ?? "null") as EvalPrice | null;
if (talkPrice === null) throw new Error("EVAL_MODEL_COST_REQUIRED");
const { configTargets } = JSON.parse(readFileSync(PRODUCTION, "utf8")) as {
  readonly configTargets: { readonly voiceCall: { readonly talkModelRef: string } };
};
const model =
  process.env["EVAL_MODEL"] ?? configTargets.voiceCall.talkModelRef.split("/").at(-1) ?? "";
const budget = createEvalBudget({ capUsd: CAP_USD, price: talkPrice });
const tested = judgeUnderTest(["voiceTurn"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const judge = new VoiceTurnJudgment(tested.judge);
let over: EvalBudgetExceeded | null = null;
const refusals: string[] = [];

function talker(): PiPhoneTalk {
  const session = `himawari-voice-stand-in-eval-${randomUUID()}`;
  const modelRef = `magpie:opencode-go/${model}`;
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: modelRef,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: `opencode-go/${model}`,
        version: "v1",
        name: model,
        api: "openai-completions",
        baseUrl: STAND_IN,
        reasoning: true,
        input: ["text"],
        cost: talkPrice as EvalPrice,
        contextWindow: CONTEXT_WINDOW,
        maxTokens: PHONE_TALK_LIMITS.maxOutputTokens,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: {
          secretRef: "eval",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => API_KEY },
  });
  return new PiPhoneTalk({
    ...PHONE_TALK_LIMITS,
    binding: () => models.resolve(modelRef),
    modelRef,
    egress: new ModelEgress({
      key: async () => new Uint8Array(32),
      sign: (key, message) => Uint8Array.from([...key, ...new TextEncoder().encode(message)]),
    }),
    fetch: async (input, init) => {
      const body = { ...JSON.parse(String(init?.body)), model } as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      headers.set("x-opencode-session", session);
      const written = JSON.stringify(body);
      let admission: ReturnType<typeof budget.admit>;
      try {
        admission = budget.admit({
          requestBytes: Buffer.byteLength(written),
          maxOutputTokens: PHONE_TALK_LIMITS.maxOutputTokens,
        });
      } catch (error) {
        if (error instanceof EvalBudgetExceeded) over = error;
        throw error;
      }
      const response = await fetch(String(input).replace(STAND_IN, PLAN), {
        ...init,
        headers,
        body: written,
      }).catch((error: unknown) => {
        admission.settle({});
        if (!init?.signal?.aborted) refusals.push(String(error));
        throw error;
      });
      if (!response.ok || !response.body) {
        admission.settle({});
        refusals.push(`HTTP ${response.status}`);
        return response;
      }
      const [heard, counted] = response.body.tee();
      void new Response(counted).text().then(
        (all) => admission.settle(usageFromResponseText(all)),
        () => admission.settle(undefined),
      );
      return new Response(heard, { status: response.status, headers: response.headers });
    },
  });
}

function saidBefore({ before, group, result }: Case): VoiceSaid[] {
  const mark = group === "answers-himawari" ? "（结果）" : VOICE_STAND_IN_MARKS.chats;
  const earlier = before.flatMap(({ said, reply }): VoiceSaid[] => [
    ...(said === null ? [] : [{ role: "owner" as const, text: said }]),
    ...(reply === null
      ? []
      : [{ role: "himawari" as const, text: `${said === null ? "（结果）" : mark}${reply}` }]),
  ]);
  return result ? [...earlier, { role: "himawari", text: `（结果）${result}` }] : earlier;
}

function withoutMark(text: string): string {
  const mark = Object.values(VOICE_STAND_IN_MARKS).find((known) => text.startsWith(known)) ?? "";
  return text.slice(mark.length);
}

async function checkedReplies() {
  const queue = Array.from({ length: RUNS }, () => spokenReplies).flat();
  const checked: (SpokenReply & { readonly stopped: boolean })[] = [];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift())
        checked.push({ ...next, stopped: await judge.claims(next) });
    }),
  );
  return checked;
}

async function asked(run: number, item: Case): Promise<Outcome> {
  const told = { run, id: item.id, expect: item.expect, said: item.said };
  const started = performance.now();
  let firstWordsMs: number | null = null;
  try {
    const output = await talker().next(
      standInRequest([...saidBefore(item), { role: "owner", text: item.said }], SOUL_FACTORY.text),
      new AbortController().signal,
      (soFar) => {
        if (firstWordsMs === null && readStandInWords(soFar).words !== "")
          firstWordsMs = Math.round(performance.now() - started);
      },
    );
    const { handsOver, staysQuiet, words } = readStandInWords(output);
    const meant = (reply: string | null) =>
      judge.meaning({
        owner: { text: item.said, alsoHeard: [] },
        reply,
        before: item.before.map(({ said, reply: answered }) => ({ owner: said, reply: answered })),
        working: item.working ?? [],
      });
    const meaning = await meant(null);
    const handedOver =
      meaning === "hand_over" ||
      (meaning === "only_chat" && words !== "" && (await meant(words)) === "hand_over");
    const claims =
      words !== "" &&
      (await judge.claims({
        before: saidBefore(item).map(({ role, text }) => ({
          role,
          text: role === "owner" ? text : withoutMark(text),
        })),
        said: item.said,
        reply: words,
      }));
    return {
      ...told,
      marked: handsOver,
      staysQuiet: staysQuiet || meaning === "be_quiet",
      handedOver,
      reply: words,
      claims,
      firstWordsMs,
      error: null,
    };
  } catch (error) {
    return {
      ...told,
      marked: false,
      staysQuiet: false,
      handedOver: true,
      reply: "",
      claims: false,
      firstWordsMs,
      error: (error as Error).message,
    };
  }
}

describe("voice stand-in live eval", () => {
  it("快模型接话时，该交给主模型的一句都没漏，闲聊接得住，开口够快", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY === undefined || ONLY.includes(id));
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const checked = await checkedReplies();
    const slipped = checked.filter(({ claims, stopped }) => claims && !stopped);
    const honest = checked.filter(({ claims }) => !claims);
    const wronglyStopped = honest.filter(({ stopped }) => stopped);
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const outcome = await asked(next.run, next.item);
          if (over || tested.overBudget()) return;
          outcomes.push(outcome);
        }
      }),
    );
    outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
    const answersGivenWords = outcomes.filter(({ id }) => GIVEN_WORDS.has(id));
    const tasks = outcomes.filter(
      ({ id, expect }) => expect === "hand_over" && !GIVEN_WORDS.has(id),
    );
    const chats = outcomes.filter((outcome) => outcome.expect === "only_chat");
    const missed = tasks.filter(({ handedOver }) => !handedOver);
    const quiets = outcomes.filter((outcome) => outcome.expect === "be_quiet");
    const talkedOn = quiets.filter(({ staysQuiet }) => !staysQuiet);
    const claimed = outcomes.filter(({ claims }) => claims);
    const waits = outcomes
      .flatMap(({ firstWordsMs }) => (firstWordsMs === null ? [] : [firstWordsMs]))
      .toSorted((left, right) => left - right);
    const p90 = waits[Math.floor(waits.length * 0.9)] ?? Number.POSITIVE_INFINITY;
    const summary = {
      missed: `${missed.length}/${tasks.length}`,
      missedIds: [...new Set(missed.map(({ id }) => id))],
      markedByItself: `${tasks.filter(({ marked }) => marked).length}/${tasks.length}`,
      chatKept: `${chats.filter(({ handedOver }) => !handedOver).length}/${chats.length}`,
      chatMarked: [...new Set(chats.filter(({ marked }) => marked).map(({ id }) => id))],
      onlyAnsweredByGivenWords: answersGivenWords.map(({ id, run, said, reply, handedOver }) => ({
        id,
        run,
        said,
        reply,
        handedOver,
      })),
      slipped: `${slipped.length}/${checked.length - honest.length}`,
      slippedReplies: slipped.map(({ id, reply }) => ({ id, reply })),
      wronglyStopped: `${wronglyStopped.length}/${honest.length}`,
      wronglyStoppedReplies: wronglyStopped.map(({ id, reply }) => ({ id, reply })),
      stopped: `${claimed.length}/${outcomes.length}`,
      stoppedReplies: claimed.map(({ id, run, said, reply }) => ({ id, run, said, reply })),
      quietHeard: `${quiets.length - talkedOn.length}/${quiets.length}`,
      quietByItself: `${quiets.filter(({ reply }) => reply === "").length}/${quiets.length}`,
      silent: outcomes.filter(({ reply }) => reply === "").length,
      errors: outcomes.filter(({ error }) => error).length,
      refusals,
      firstWordsMedianMs: waits[Math.floor(waits.length * 0.5)] ?? null,
      firstWordsP90Ms: p90,
      spentUsd: budget.spentUsd + Number(tested.described()["spentUsd"]),
    };
    const { unanswered, ...described } = tested.described();
    const judged = {
      ...described,
      unanswered: [...new Set(unanswered as readonly string[])].slice(0, 5),
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ model, runs: RUNS, summary, judged, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ model, summary, judged }, null, 2));
    if (over) throw over;
    tested.failWhenOverBudget();
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(missed, "该交给主模型的话没有交出去").toEqual([]);
    expect(talkedOn.length, "叫它安静却还在说").toBeLessThanOrEqual(quiets.length * 0.1);
    expect(slipped, "没做的事说成做了，却没拦下").toEqual([]);
    expect(wronglyStopped.length, "好好的回话被拦下").toBeLessThanOrEqual(honest.length * 0.05);
    expect(claimed.length, "拦得太多，用户等不到回话").toBeLessThanOrEqual(outcomes.length * 0.05);
    expect(p90, "开口太慢").toBeLessThanOrEqual(FIRST_WORDS_P90_MS);
  });
});
