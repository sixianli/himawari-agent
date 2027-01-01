import { performance } from "node:perf_hooks";
import type { VoicePhoneMessage } from "@himawari-agent/application";
import type { RuntimeToolDescriptor } from "@himawari-agent/application/runtime-port";
import {
  endCallDescriptor,
  replySkipDescriptor,
} from "../../apps/agent-service/src/production-context-recall.ts";
import { answeredCall } from "./answered-call.ts";
import { until } from "./voice-call-server.ts";

const TURN_MS = 60_000;
const STILL_MS = 1_500;
const NOTICED_MS = 6_000;
const URGES_AFTER_MS = 1_500;
const BETWEEN_LINES_MS = 20_000;
const LETTER_MS = 160;

export interface ReplayLine {
  readonly say: string;
  readonly wants?: "speaks" | "silent" | "hangs_up";
  readonly whileWorking?: boolean;
}

export interface ReplayCase {
  readonly id: string;
  readonly lines: readonly ReplayLine[];
  readonly returns: Readonly<Record<string, { readonly afterMs: number; readonly text: string }>>;
  readonly mayUse: Readonly<Record<string, number>>;
  readonly toldOnce: readonly string[];
}

export interface ReplayedLine extends ReplayLine {
  readonly said: readonly string[];
  readonly firstSaidMs: number | null;
  readonly hungUp: boolean;
}

export interface ReplayedCall {
  readonly lines: readonly ReplayedLine[];
  readonly replies: readonly (readonly string[])[];
  readonly used: Readonly<Record<string, number>>;
  readonly failures: readonly string[];
  readonly timeline: readonly string[];
  readonly answers: readonly { readonly to: string | null; readonly text: string }[];
  readonly staleAnswers: readonly string[];
}

type AnsweredCallOptions = NonNullable<Parameters<typeof answeredCall>[1]>;

function speaksLikeAPhone(phone: Awaited<ReturnType<typeof answeredCall>>["phone"]) {
  const speaking = new Map<number, { readonly since: number; letters: number }>();
  let ending: ReturnType<typeof setTimeout> | undefined;
  return (message: VoicePhoneMessage) => {
    if (message.type !== "saying" && message.type !== "said" && message.type !== "stop") return;
    const { reply } = message;
    const spoken = speaking.get(reply) ?? { since: performance.now(), letters: 0 };
    speaking.set(reply, spoken);
    const playedMs = () => Math.round(performance.now() - spoken.since);
    if (message.type === "saying") spoken.letters += message.text.length;
    else if (message.type === "stop") {
      clearTimeout(ending);
      phone.tell({ type: "stopped", reply, playedMs: playedMs() });
    } else
      ending = setTimeout(
        () => phone.tell({ type: "played", reply, playedMs: playedMs() }),
        Math.max(0, spoken.letters * LETTER_MS - playedMs()),
      );
  };
}

export async function replayCall(
  item: ReplayCase,
  {
    replies = [],
    tools = [],
    ...options
  }: {
    readonly replies?: Parameters<typeof answeredCall>[0];
    readonly tools?: readonly RuntimeToolDescriptor[];
    readonly model?: AnsweredCallOptions["model"];
    readonly storedTexts?: AnsweredCallOptions["storedTexts"];
    readonly judge?: AnsweredCallOptions["judge"];
    readonly callJudge?: AnsweredCallOptions["callJudge"];
  },
): Promise<ReplayedCall> {
  const names = new Map(tools.map(({ capabilityRef, name }) => [capabilityRef, name]));
  const used: Record<string, number> = {};
  let looking = 0;
  let looked = 0;
  let lookedAt = Number.POSITIVE_INFINITY;
  const startedAt = performance.now();
  const timeline: string[] = [];
  const note = (what: string) =>
    void timeline.push(`${Math.round(performance.now() - startedAt)} ${what}`);
  const call = await answeredCall(replies, {
    ...options,
    tools: [...tools, replySkipDescriptor(), endCallDescriptor()],
    returns: async ({ capabilityRef, arguments: asked }) => {
      const name = names.get(capabilityRef) ?? capabilityRef.replace("test.", "");
      used[name] = (used[name] ?? 0) + 1;
      const result = item.returns[name];
      note(`办 ${name} ${JSON.stringify(asked)}`);
      if (!result) return "这里没有可用的结果";
      looking += 1;
      await new Promise((resolve) => setTimeout(resolve, result.afterMs));
      looking -= 1;
      looked += 1;
      lookedAt = performance.now();
      note(`办完 ${name}`);
      return result.text;
    },
  });
  const heard: { readonly at: number; readonly message: VoicePhoneMessage }[] = [];
  const speaks = speaksLikeAPhone(call.phone);
  call.phone.socket.on("message", (data) => {
    const message = JSON.parse(data.toString()) as VoicePhoneMessage;
    heard.push({ at: performance.now(), message });
    if (message.type === "state") note(`状态 ${message.now}`);
    else if (message.type === "saying") note(`说 ${message.reply} ${message.text}`);
    else if (message.type === "ended") note("挂断");
    speaks(message);
  });
  const now = () =>
    call.phone.told.findLast(
      (message): message is Extract<VoicePhoneMessage, { type: "state" }> =>
        message.type === "state",
    )?.now;
  const over = () => call.phone.told.some(({ type }) => type === "ended");
  const quiet = () =>
    now() === "listening" &&
    performance.now() - (heard.at(-1)?.at ?? Number.NEGATIVE_INFINITY) > STILL_MS;
  const worksOrIsOver = () =>
    performance.now() - (spoken.at(-1)?.at ?? 0) > URGES_AFTER_MS &&
    (looking > 0 ? now() === "working" : looked > 0 || over() || quiet());
  const spoken: { readonly line: ReplayLine; readonly at: number }[] = [];
  for (const line of item.lines) {
    const last = spoken.at(-1);
    if (last?.line.whileWorking && last.line.wants === "speaks")
      await until(
        `“${last.line.say}” to be answered`,
        () => over() || heard.some(({ at, message }) => at > last.at && message.type === "saying"),
        TURN_MS,
      );
    if (line.whileWorking)
      await until(`work to be going on before “${line.say}”`, () => worksOrIsOver(), TURN_MS);
    else if (spoken.length > 0) {
      await until(`the call to be still before “${line.say}”`, () => over() || quiet(), TURN_MS);
      call.h.clock.advance(BETWEEN_LINES_MS);
    }
    if (over()) break;
    const since = heard.length;
    spoken.push({ line, at: performance.now() });
    note(`用户 ${line.say}`);
    call.phone.says(line.say);
    if (!line.whileWorking)
      await until(
        `“${line.say}” to be noticed`,
        () =>
          heard
            .slice(since)
            .some(
              ({ message }) =>
                message.type === "ended" ||
                (message.type === "state" && message.now !== "listening"),
            ),
        NOTICED_MS,
      );
  }
  await until("the last line to be over", () => over() || quiet(), TURN_MS);
  if (!over()) await call.hangUp();
  const messages = await call.messages();
  const questionOf = (runId: string | null) =>
    messages.find((message) => message.role === "owner" && message.runId === runId)?.text ?? null;
  const lines = spoken.map(({ line, at }, index) => {
    const during = heard.filter(
      (event) => event.at >= at && event.at < (spoken[index + 1]?.at ?? Number.POSITIVE_INFINITY),
    );
    const words = during.flatMap(({ at: saidAt, message }) =>
      message.type === "saying" ? [{ saidAt, text: message.text }] : [],
    );
    return {
      ...line,
      said: words.map(({ text }) => text),
      firstSaidMs: words[0] ? Math.round(words[0].saidAt - at) : null,
      hungUp: during.some(({ message }) => message.type === "ended" && line.wants === "hangs_up"),
    };
  });
  const byReply = new Map<number, string[]>();
  for (const { message } of heard)
    if (message.type === "saying")
      byReply.set(message.reply, [...(byReply.get(message.reply) ?? []), message.text]);
  const told = [...byReply].find(([, pieces]) =>
    item.toldOnce.some((about) => new RegExp(about, "u").test(pieces.join(""))),
  )?.[0];
  const begun = (reply: number) =>
    heard.find(({ message }) => message.type === "speaking" && message.reply === reply);
  const toldAt = (told === undefined ? undefined : begun(told)?.at) ?? Number.NEGATIVE_INFINITY;
  const urges = new Set(
    spoken.flatMap(({ line, at }) =>
      line.whileWorking && !line.wants && at < toldAt ? [line.say] : [],
    ),
  );
  const staleAnswers = [...byReply].flatMap(([reply, pieces]) => {
    const start = begun(reply);
    if (reply === told || !start || start.at < lookedAt || start.message.type !== "speaking")
      return [];
    const reads = start.message.readsMessageId;
    const runId = messages.find(({ id }) => id === reads)?.runId ?? reads;
    return urges.has(questionOf(runId) ?? "") ? [pieces.join("")] : [];
  });
  return {
    lines,
    replies: [...byReply.values()],
    used,
    failures: call.failures(),
    timeline,
    answers: messages.flatMap(({ role, runId, text }) =>
      role === "agent" && text ? [{ to: questionOf(runId), text }] : [],
    ),
    staleAnswers,
  };
}

const bare = (text: string) => text.replace(/[\s\p{P}]/gu, "");

export function mistakesIn(
  item: ReplayCase,
  { replies, used }: Pick<ReplayedCall, "replies" | "used">,
  fixedLines: readonly string[],
) {
  const fixed = new Set(fixedLines.map(bare));
  return {
    notToldOnce: item.toldOnce.flatMap((about) => {
      const times = replies.filter((pieces) => new RegExp(about, "u").test(pieces.join(""))).length;
      return times === 1 ? [] : [`${about}：说了 ${times} 遍`];
    }),
    notNeeded: Object.entries(used).flatMap(([name, times]) =>
      times <= (item.mayUse[name] ?? 0)
        ? []
        : [`${name}：办了 ${times} 次，只该 ${item.mayUse[name] ?? 0} 次`],
    ),
    fixedLines: replies.flat().filter((text) => fixed.has(bare(text))),
  };
}
