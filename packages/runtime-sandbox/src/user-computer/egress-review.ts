import type { ProjectLine } from "./project-line.ts";

export interface EgressSubmission {
  readonly line: ProjectLine;
  readonly method: string;
  readonly url: string;
  readonly contentType: string | null;
  readonly body: string;
  readonly bodyIsText: boolean;
  readonly bodyTruncated: boolean;
}

export type EgressRefusalReason = "LEAVES_SOMETHING_BEHIND" | "NOT_JUDGED";

export type EgressVerdict =
  | { readonly action: "allow" }
  | { readonly action: "deny"; readonly reason: EgressRefusalReason };

export type EgressReview = (
  submission: EgressSubmission,
  signal: AbortSignal,
) => Promise<EgressVerdict>;

export interface EgressReviewChannel {
  readonly write: (line: string) => void;
  readonly close: () => void;
  readonly closed: AbortSignal;
}

interface Waiting {
  readonly submission: EgressSubmission;
  readonly settle: (verdict: EgressVerdict) => void;
}

const NOT_JUDGED: EgressVerdict = Object.freeze({ action: "deny", reason: "NOT_JUDGED" });

function verdictOf(value: unknown): EgressVerdict {
  const answer = value as { readonly action?: unknown; readonly reason?: unknown } | null;
  if (answer?.action === "allow") return { action: "allow" };
  return answer?.action === "deny" && answer.reason === "LEAVES_SOMETHING_BEHIND"
    ? { action: "deny", reason: answer.reason }
    : NOT_JUDGED;
}

export class EgressReviewDesk {
  readonly #waitMs: number;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;
  readonly #reviewers = new Map<string, EgressReviewChannel[]>();

  constructor(waitMs: number) {
    this.#waitMs = waitMs;
  }

  readonly review: EgressReview = (submission, signal) =>
    new Promise((resolve) => {
      const id = this.#next++;
      const settle = (verdict: EgressVerdict) => {
        if (!this.#waiting.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", giveUp);
        resolve(verdict);
      };
      const giveUp = () => settle(NOT_JUDGED);
      const timer = setTimeout(giveUp, this.#waitMs);
      this.#waiting.set(id, { submission, settle });
      signal.addEventListener("abort", giveUp, { once: true });
      if (signal.aborted) giveUp();
      else this.#ask(id, submission);
    });

  attach(ownerId: string, channel: EgressReviewChannel): (message: unknown) => void {
    this.#reviewers.set(ownerId, [...(this.#reviewers.get(ownerId) ?? []), channel]);
    channel.closed.addEventListener("abort", () => this.#detach(ownerId, channel), { once: true });
    this.#askAgain(ownerId);
    return (message) => {
      const answer = message as { readonly id?: unknown; readonly verdict?: unknown } | null;
      if (typeof answer?.id !== "number") return;
      const waiting = this.#waiting.get(answer.id);
      if (waiting?.submission.line.ownerId === ownerId) waiting.settle(verdictOf(answer.verdict));
    };
  }

  close(): void {
    for (const channel of [...this.#reviewers.values()].flat()) channel.close();
    for (const { settle } of [...this.#waiting.values()]) settle(NOT_JUDGED);
  }

  #detach(ownerId: string, channel: EgressReviewChannel): void {
    const left = (this.#reviewers.get(ownerId) ?? []).filter((other) => other !== channel);
    if (left.length === 0) {
      this.#reviewers.delete(ownerId);
      return;
    }
    this.#reviewers.set(ownerId, left);
    this.#askAgain(ownerId);
  }

  #askAgain(ownerId: string): void {
    for (const [id, { submission }] of this.#waiting)
      if (submission.line.ownerId === ownerId) this.#ask(id, submission);
  }

  #ask(id: number, submission: EgressSubmission): void {
    this.#reviewers
      .get(submission.line.ownerId)
      ?.at(-1)
      ?.write(`${JSON.stringify({ id, submission })}\n`);
  }
}
