import type {
  OwnerRuleScope,
  ProjectLetterRecord,
  ProjectStorePort,
} from "@himawari-agent/application";
import {
  PROJECT_LETTER,
  PROJECT_LETTER_ANSWER,
  PROJECT_LETTER_NOT_RELATED,
  PROJECT_LETTER_NOT_WAITED,
  PROJECT_LETTER_TO_COORDINATOR,
  PROJECT_LETTERS_UNANSWERED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { type PlannedPiece, samePlace } from "./production-project-plan.js";
import type { ProjectDesk } from "./production-subthreads.js";
import type { ProjectLetter } from "./project-letter-extension.js";

const COORDINATOR = "统筹";

const KIND_WORDS: Readonly<Record<ProjectLetter["kind"], string>> = {
  ask: "问你",
  change: "告诉你一处会影响你的变化",
  settle: "和你商量撞在一起的那处怎么合",
  plan: "计划里有不对的地方",
};

const WHY = {
  asked: "这是写给你的。",
  over: "它要找的那件现在没有在做，你照记录回答，或者决定派不派活。",
  again: "这两件为同一处已经一来一回过，还没说清，由你定，两件都要告诉。",
  unanswered: "对方没有回就交活了，由你来答。",
} as const;

export interface LetterPiece extends PlannedPiece {
  readonly uses: readonly string[];
  readonly working: boolean;
}

export interface ProjectLettersOptions {
  readonly scope: OwnerRuleScope;
  readonly store: Pick<ProjectStorePort, "addLetter" | "settleLetter" | "listLetters">;
  readonly desk: Pick<ProjectDesk, "say" | "raise">;
  readonly put: (letterId: string, letter: ProjectLetter) => Promise<string>;
  readonly read: (contentRef: string) => Promise<ProjectLetter>;
  readonly now: () => string;
}

const touching = (one: readonly string[], other: readonly string[]) =>
  one.some((path) => other.some((theirs) => samePlace(path, theirs) !== undefined));

export function relatedPieces(one: LetterPiece, other: LetterPiece): boolean {
  return (
    one.waitsFor.includes(other.threadId) ||
    other.waitsFor.includes(one.threadId) ||
    touching([...one.keeps, ...one.uses], [...other.keeps, ...other.uses]) ||
    touching(one.touches, other.touches)
  );
}

export interface ShownLetter {
  readonly from: string;
  readonly to: string;
  readonly about: string;
  readonly text: string;
  readonly at: string;
  readonly unanswered?: true;
}

export class ProjectLetters {
  readonly #options: ProjectLettersOptions;

  constructor(options: ProjectLettersOptions) {
    this.#options = options;
  }

  async deliver(input: {
    readonly id: string;
    readonly projectId: string;
    readonly from: string;
    readonly pieces: readonly LetterPiece[];
    readonly letter: ProjectLetter;
  }): Promise<void> {
    const { id, projectId, from, pieces, letter } = input;
    const { desk } = this.#options;
    const before = await this.#all(projectId);
    if (before.some((one) => one.id === id)) return;
    const mine = pieces.find(({ threadId }) => threadId === from);
    if (!mine) throw new Error("PROJECT_LETTER_SENDER_MISSING");
    const back = (text: string) => desk.say(from, text, [id, "back"]);
    const other = pieces.find(({ title }) => title === letter.to.trim());

    if (letter.answers !== undefined) {
      const asked = before.find(
        (one) => one.id === letter.answers && one.toThreadId === from && one.settledAt === null,
      );
      if (!asked) return back(PROJECT_LETTER_NOT_WAITED.text);
      const asker = pieces.find(({ threadId }) => threadId === asked.fromThreadId);
      await this.#keep(input, asked.fromThreadId, asked.id);
      await this.#settle(asked.id);
      await this.#settle(id);
      if (!asker?.working) return;
      return desk.say(
        asked.fromThreadId,
        renderPrompt(PROJECT_LETTER_ANSWER, {
          from: mine.title,
          about: letter.about,
          text: letter.text,
        }),
        [id, "answer"],
      );
    }

    if (letter.kind === "plan" || letter.to.trim() === COORDINATOR)
      return this.#raise(input, mine, WHY.asked);
    if (!other || other === mine || !relatedPieces(mine, other)) {
      const near = pieces.filter((one) => one !== mine && one.working && relatedPieces(mine, one));
      return back(
        renderPrompt(PROJECT_LETTER_NOT_RELATED, {
          to: letter.to,
          related: near.length === 0 ? "没有" : near.map(({ title }) => title).join("、"),
        }),
      );
    }
    if (!other.working) return this.#raise(input, mine, WHY.over);
    const pair = [mine.threadId, other.threadId];
    const again = before.some(
      (one) =>
        one.answersId === null &&
        one.toThreadId !== null &&
        pair.includes(one.fromThreadId) &&
        pair.includes(one.toThreadId) &&
        one.letter.about.trim() === letter.about.trim(),
    );
    if (again) return this.#raise(input, mine, WHY.again);
    await this.#keep(input, other.threadId, null);
    if (letter.kind === "change") await this.#settle(id);
    await desk.say(
      other.threadId,
      renderPrompt(PROJECT_LETTER, {
        from: mine.title,
        kind: KIND_WORDS[letter.kind],
        about: letter.about,
        text: letter.text,
        answer:
          letter.kind === "change" ? "不用回。" : `回它时 answers 写 ${id}，to 写“${mine.title}”。`,
      }),
      [id, "letter"],
    );
  }

  async handedIn(projectId: string, threadId: string, title: string): Promise<void> {
    const waiting = (await this.#all(projectId)).filter(
      (one) => one.toThreadId === threadId && one.settledAt === null,
    );
    if (waiting.length === 0) return;
    await this.#options.desk.raise(
      threadId,
      renderPrompt(PROJECT_LETTERS_UNANSWERED, {
        title,
        letters: waiting.map(({ letter }) => `- ${letter.about}：${letter.text}`).join("\n"),
        why: WHY.unanswered,
      }),
      [waiting.map(({ id }) => id), "unanswered"],
    );
    for (const { id } of waiting) await this.#settle(id);
  }

  async shown(
    projectId: string,
    titleOf: (threadId: string) => string,
    limit: number,
    threadId?: string,
  ): Promise<readonly ShownLetter[]> {
    const letters = (await this.#all(projectId)).filter(
      (one) =>
        threadId === undefined || one.fromThreadId === threadId || one.toThreadId === threadId,
    );
    return letters.slice(-limit).map(({ fromThreadId, letter, ...one }) => ({
      from: titleOf(fromThreadId),
      to: one.toThreadId === null ? COORDINATOR : titleOf(one.toThreadId),
      about: letter.about,
      text: letter.text,
      at: one.sentAt,
      ...(one.settledAt === null ? { unanswered: true } : {}),
    }));
  }

  async #raise(
    input: Parameters<ProjectLetters["deliver"]>[0],
    mine: LetterPiece,
    why: string,
  ): Promise<void> {
    const { id, letter } = input;
    await this.#keep(input, null, null);
    await this.#settle(id);
    await this.#options.desk.raise(
      mine.threadId,
      renderPrompt(PROJECT_LETTER_TO_COORDINATOR, {
        from: mine.title,
        to: letter.to,
        about: letter.about,
        text: letter.text,
        why,
      }),
      [id, "raise"],
    );
  }

  async #keep(
    { id, projectId, from, letter }: Parameters<ProjectLetters["deliver"]>[0],
    to: string | null,
    answersId: string | null,
  ): Promise<void> {
    const { now, put, scope, store } = this.#options;
    await store.addLetter({
      ...scope,
      id,
      projectId,
      fromThreadId: from,
      toThreadId: to,
      answersId,
      contentRef: await put(id, letter),
      now: now(),
    });
  }

  #settle(id: string): Promise<void> {
    const { now, scope, store } = this.#options;
    return store.settleLetter({ ...scope, id, now: now() });
  }

  async #all(
    projectId: string,
  ): Promise<readonly (ProjectLetterRecord & { readonly letter: ProjectLetter })[]> {
    const { read, scope, store } = this.#options;
    const letters = await store.listLetters({ ...scope, projectId });
    return Promise.all(
      letters.map(async (one) => ({ ...one, letter: await read(one.contentRef) })),
    );
  }
}
