import type { GithubAccess, GithubAccessOf } from "./github-egress.ts";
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

type Question = { readonly submission: EgressSubmission } | { readonly github: ProjectLine };

interface Waiting {
  readonly ownerId: string;
  readonly question: Question;
  readonly settle: (answer: unknown) => void;
}

const NOT_JUDGED: EgressVerdict = Object.freeze({ action: "deny", reason: "NOT_JUDGED" });

function verdictOf(value: unknown): EgressVerdict {
  const answer = value as { readonly action?: unknown; readonly reason?: unknown } | null;
  if (answer?.action === "allow") return { action: "allow" };
  return answer?.action === "deny" && answer.reason === "LEAVES_SOMETHING_BEHIND"
    ? { action: "deny", reason: answer.reason }
    : NOT_JUDGED;
}

function accessOf(value: unknown): GithubAccess | null | undefined {
  if (value === null) return null;
  const { repository, branchPrefix, token } = (value ?? {}) as Partial<
    Record<keyof GithubAccess, unknown>
  >;
  return typeof repository === "string" &&
    typeof branchPrefix === "string" &&
    typeof token === "string" &&
    branchPrefix !== "" &&
    token !== ""
    ? { repository, branchPrefix, token }
    : undefined;
}

export class EgressReviewDesk {
  readonly #waitMs: number;
  readonly #waiting = new Map<number, Waiting>();
  #next = 1;
  readonly #reviewers = new Map<string, EgressReviewChannel[]>();

  constructor(waitMs: number) {
    this.#waitMs = waitMs;
  }

  readonly review: EgressReview = async (submission, signal) =>
    verdictOf(await this.#answer(submission.line.ownerId, { submission }, signal));

  readonly githubAccess: GithubAccessOf = async (line, signal) => {
    const access = accessOf(await this.#answer(line.ownerId, { github: line }, signal));
    if (access === undefined) throw new Error("GITHUB_ACCESS_NOT_ANSWERED");
    return access;
  };

  #answer(ownerId: string, question: Question, signal: AbortSignal): Promise<unknown> {
    return new Promise((resolve) => {
      const id = this.#next++;
      const settle = (answer: unknown) => {
        if (!this.#waiting.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", giveUp);
        resolve(answer);
      };
      const giveUp = () => settle(undefined);
      const timer = setTimeout(giveUp, this.#waitMs);
      this.#waiting.set(id, { ownerId, question, settle });
      signal.addEventListener("abort", giveUp, { once: true });
      if (signal.aborted) giveUp();
      else this.#ask(id);
    });
  }

  attach(ownerId: string, channel: EgressReviewChannel): (message: unknown) => void {
    this.#reviewers.set(ownerId, [...(this.#reviewers.get(ownerId) ?? []), channel]);
    channel.closed.addEventListener("abort", () => this.#detach(ownerId, channel), { once: true });
    this.#askAgain(ownerId);
    return (message) => {
      const answer = message as { readonly id?: unknown; readonly answer?: unknown } | null;
      if (typeof answer?.id !== "number") return;
      const waiting = this.#waiting.get(answer.id);
      if (waiting?.ownerId === ownerId) waiting.settle(answer.answer);
    };
  }

  close(): void {
    for (const channel of [...this.#reviewers.values()].flat()) channel.close();
    for (const { settle } of [...this.#waiting.values()]) settle(undefined);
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
    for (const [id, waiting] of this.#waiting) if (waiting.ownerId === ownerId) this.#ask(id);
  }

  #ask(id: number): void {
    const { ownerId, question } = this.#waiting.get(id) as Waiting;
    this.#reviewers
      .get(ownerId)
      ?.at(-1)
      ?.write(`${JSON.stringify({ id, ...question })}\n`);
  }
}
