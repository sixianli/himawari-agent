import type { RunId, ThreadId } from "@himawari-agent/domain";
import { type ProcessStepLocale, processStepLocale } from "@himawari-agent/gateway-contracts";
import type { PayloadRef } from "../ports/common.js";
import { joinedWords, type RunAccount, type RunStep } from "./run-account.js";
import { shownToolActivity } from "./thread-execution-projection.js";

const NAMED_STEPS = 8;

interface EndingWords {
  readonly stoppedAt: (step: string) => string;
  readonly stopped: string;
  readonly done: (steps: string, total: number, all: boolean) => string;
  readonly failed: (steps: string, total: number, all: boolean) => string;
  readonly between: string;
  readonly sentences: string;
}

const ENDING_WORDS: Readonly<Record<ProcessStepLocale, EndingWords>> = {
  "zh-CN": {
    stoppedAt: (step) => `这件事做到「${step}」这一步时出错，停下了。`,
    stopped: "这件事做到这里出错，停下了。",
    done: (steps, total, all) =>
      all ? `已经做完：${steps}。` : `已经做完 ${total} 步，最近的是：${steps}。`,
    failed: (steps, total, all) =>
      all ? `没做成：${steps}。` : `没做成 ${total} 步，最近的是：${steps}。`,
    between: "、",
    sentences: "",
  },
  en: {
    stoppedAt: (step) => `An error stopped this at “${step}”.`,
    stopped: "An error stopped this here.",
    done: (steps, total, all) =>
      all ? `Finished: ${steps}.` : `Finished ${total} steps, most recently: ${steps}.`,
    failed: (steps, total, all) =>
      all ? `Didn’t work: ${steps}.` : `${total} steps didn’t work, most recently: ${steps}.`,
    between: ", ",
    sentences: " ",
  },
  ja: {
    stoppedAt: (step) => `「${step}」のところでエラーが起き、止まりました。`,
    stopped: "ここでエラーが起き、止まりました。",
    done: (steps, total, all) =>
      all ? `終わったこと：${steps}。` : `${total} 件が終わりました。直近は：${steps}。`,
    failed: (steps, total, all) =>
      all ? `できなかったこと：${steps}。` : `${total} 件ができませんでした。直近は：${steps}。`,
    between: "、",
    sentences: "",
  },
};

function named(steps: readonly RunStep[], locale: string): readonly string[] {
  const names = steps.map(
    (step) => shownToolActivity(step.arguments, step.name, locale).activity || step.name,
  );
  return names.filter((name, index) => names.lastIndexOf(name) === index);
}

export function stoppedByErrorSentence(steps: readonly RunStep[], locale: string): string {
  if (steps.length === 0) return "";
  const words = ENDING_WORDS[processStepLocale(locale)];
  const at = named(
    steps.filter(({ outcome }) => outcome === "unfinished"),
    locale,
  ).at(-1);
  const done = named(
    steps.filter(({ outcome }) => outcome === "succeeded"),
    locale,
  );
  const failed = named(
    steps.filter(({ outcome }) => outcome === "failed"),
    locale,
  ).filter((name) => !done.includes(name) && name !== at);
  const listed = (names: readonly string[], say: EndingWords["done"]) =>
    names.length === 0
      ? []
      : [
          say(
            names.slice(-NAMED_STEPS).join(words.between),
            names.length,
            names.length <= NAMED_STEPS,
          ),
        ];
  return [
    at ? words.stoppedAt(at) : words.stopped,
    ...listed(done, words.done),
    ...listed(failed, words.failed),
  ].join(words.sentences);
}

export type RunEnding = "stopped" | "failed";

export interface RunEndingWordsDependencies {
  readonly account: (runId: RunId) => Promise<RunAccount>;
  readonly answerLocale: (threadId: ThreadId) => Promise<string>;
  readonly keep: (input: {
    readonly runId: RunId;
    readonly ending: RunEnding;
    readonly text: string;
  }) => Promise<PayloadRef>;
}

export class RunEndingWords {
  readonly #dependencies: RunEndingWordsDependencies;

  constructor(dependencies: RunEndingWordsDependencies) {
    this.#dependencies = dependencies;
  }

  async stopped(runId: RunId): Promise<PayloadRef | null> {
    const account = await this.#dependencies.account(runId);
    return this.#keep(runId, "stopped", [joinedWords(account.said)]);
  }

  async failed(runId: RunId, threadId: ThreadId): Promise<PayloadRef | null> {
    const account = await this.#dependencies.account(runId);
    return this.#keep(runId, "failed", [
      joinedWords(account.said),
      stoppedByErrorSentence(account.steps, await this.#dependencies.answerLocale(threadId)),
    ]);
  }

  async #keep(
    runId: RunId,
    ending: RunEnding,
    parts: readonly string[],
  ): Promise<PayloadRef | null> {
    const text = parts.filter((part) => part.trim()).join("\n\n");
    return text ? this.#dependencies.keep({ runId, ending, text }) : null;
  }
}
