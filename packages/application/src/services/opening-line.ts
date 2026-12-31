import { type ExecutionLiveFeed, forgetOldest } from "./execution-live-feed.js";
import { toolsStartWork } from "./run-account.js";

export const OPENING_HELD_MS = 500;

type AssistantText = Parameters<ExecutionLiveFeed["assistantText"]>[0];
type ToolProgress = Parameters<ExecutionLiveFeed["toolProgress"]>[0];
type Withdrawal = Parameters<ExecutionLiveFeed["withdraw"]>[0];

interface Round {
  first?: AssistantText | undefined;
  held?: ReturnType<typeof setTimeout> | undefined;
  step: "opening" | "first_tools" | "over";
  hidden: boolean;
}

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

function isOneSentence(text: string): boolean {
  const written = text.trim();
  return !written.includes("\n") && [...sentences.segment(written)].length <= 1;
}

export class OpeningLine {
  readonly #feed: ExecutionLiveFeed;
  readonly #rounds = new Map<string, Round>();

  constructor(feed: ExecutionLiveFeed) {
    this.#feed = feed;
  }

  assistantText(input: AssistantText): void {
    if (!input.threadId || input.text.length === 0) return;
    const round = this.#round(input.runId);
    if (round.step !== "opening") {
      if (round.first?.timestamp === input.timestamp && round.hidden) return;
      this.#giveBack(round);
      this.#feed.assistantText(input);
      return;
    }
    const started = round.first !== undefined;
    if (started && round.first?.timestamp !== input.timestamp) {
      this.#release(round);
      round.step = "over";
      this.#feed.assistantText(input);
      return;
    }
    round.first = input;
    if (!isOneSentence(input.text)) {
      this.#release(round);
      return;
    }
    if (!started) round.held = setTimeout(() => this.#release(round), OPENING_HELD_MS);
    else if (round.held === undefined) this.#feed.assistantText(input);
  }

  assistantTextOver(input: Withdrawal): void {
    this.#feed.assistantTextOver(input);
  }

  toolProgress(input: ToolProgress): void {
    this.#place(input);
    this.#feed.toolProgress(input);
  }

  withdraw(input: Withdrawal): void {
    const round = this.#round(input.runId);
    if (round.first?.timestamp === input.timestamp) {
      clearTimeout(round.held);
      round.held = undefined;
      round.first = undefined;
      round.hidden = false;
    }
    this.#feed.withdraw(input);
  }

  readAloud(runId: string): void {
    const round = this.#round(runId);
    if (round.step === "opening") this.#release(round);
    this.#giveBack(round);
    round.step = "over";
  }

  #place({ threadId, runId, calls }: ToolProgress): void {
    if (!threadId) return;
    const round = this.#round(runId);
    if (calls.length === 0) {
      if (round.step === "opening") this.#release(round);
      round.step = "over";
      return;
    }
    if (round.step === "over") {
      this.#feed.opening({ threadId, runId, words: null });
      return;
    }
    if (round.step === "first_tools") return;
    if (!toolsStartWork(calls.map(({ name }) => name))) {
      this.#release(round);
      return;
    }
    round.step = "first_tools";
    const { first } = round;
    if (!first || !isOneSentence(first.text)) {
      this.#release(round);
      return;
    }
    clearTimeout(round.held);
    round.held = undefined;
    round.hidden = true;
    this.#feed.withdraw(first);
    this.#feed.opening({ threadId, runId, words: first.text.trim() });
  }

  #giveBack(round: Round): void {
    if (!round.hidden || !round.first) return;
    round.hidden = false;
    this.#feed.giveBack(round.first);
    this.#feed.opening({ ...round.first, words: null });
    this.#feed.assistantText(round.first);
  }

  #release(round: Round): void {
    clearTimeout(round.held);
    round.held = undefined;
    if (round.first) this.#feed.assistantText(round.first);
  }

  #round(runId: string): Round {
    const known = this.#rounds.get(runId);
    if (known) return known;
    const round: Round = { step: "opening", hidden: false };
    this.#rounds.set(runId, round);
    forgetOldest(this.#rounds);
    return round;
  }
}
