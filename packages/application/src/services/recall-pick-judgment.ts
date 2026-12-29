import { RECALL_PICK_EACH, RECALL_PICK_QUESTION } from "@himawari-agent/prompt-catalog";
import { JudgmentFailure, type JudgmentPort } from "../ports/judgment.js";
import type {
  RecallPick,
  RecallPickPort,
  RecallPickRequest,
  RecallTalkLine,
} from "../ports/recall-pick.js";
import { JUDGMENT_DATA_MAXIMUM_BYTES, judgmentDataBytes } from "./judgment-data.js";

const RECALL_PICK_CHOICES = ["needed", "not_needed"] as const;
const ITEMS_ASKED_TOGETHER = 40;
const SAID_CHARACTERS = 4_000;
const BEFORE_CHARACTERS = 1_200;
const ITEM_LINE_CHARACTERS = 400;
const ITEM_CHARACTERS = 1_200;

interface Item {
  readonly id: string;
  readonly kind: "memories" | "turns";
  readonly source: string;
  readonly shown: Readonly<Record<string, unknown>>;
}

function bothEnds(text: string, maximum: number): string {
  const characters = [...text];
  if (characters.length <= maximum) return text;
  const half = Math.floor((maximum - 1) / 2);
  return `${characters.slice(0, half).join("")}…${characters.slice(-half).join("")}`;
}

function opening(text: string, maximum: number): string {
  return [...text].slice(0, maximum).join("");
}

function spoken({ from }: RecallTalkLine): string {
  return from === "user" ? "用户说" : "Himawari说";
}

function openingsOf(lines: readonly RecallTalkLine[]): readonly Record<string, string>[] {
  const shown: Record<string, string>[] = [];
  let room = ITEM_CHARACTERS;
  for (const line of lines) {
    if (room <= 0) break;
    const text = opening(line.text, Math.min(ITEM_LINE_CHARACTERS, room));
    room -= text.length;
    shown.push({ [spoken(line)]: text });
  }
  return shown;
}

function itemsOf({ memories, turns }: RecallPickRequest): readonly Item[] {
  return [
    ...memories.map(({ id: source, text }, index) => {
      const id = `m${index + 1}`;
      const shown = { id, 记忆: opening(text, ITEM_CHARACTERS) };
      return { id, kind: "memories" as const, source, shown };
    }),
    ...turns.map(({ id: source, day, lines }, index) => {
      const id = `t${index + 1}`;
      const shown = { id, date: day, lines: openingsOf(lines) };
      return { id, kind: "turns" as const, source, shown };
    }),
  ];
}

function askedTogether(items: readonly Item[], roomBytes: number): readonly (readonly Item[])[] {
  const groups: Item[][] = [];
  let room = 0;
  for (const item of items) {
    const bytes = judgmentDataBytes(item.shown) + 1;
    const last = groups.at(-1);
    if (last && last.length < ITEMS_ASKED_TOGETHER && bytes <= room) {
      last.push(item);
      room -= bytes;
    } else {
      groups.push([item]);
      room = roomBytes - bytes;
    }
  }
  return groups;
}

export class RecallPickJudgment implements RecallPickPort {
  readonly #judge: JudgmentPort;

  constructor(judge: JudgmentPort) {
    this.#judge = judge;
  }

  async pick(request: RecallPickRequest, signal?: AbortSignal): Promise<RecallPick> {
    const talk = {
      said: bothEnds(request.said, SAID_CHARACTERS),
      before: request.before.map((line) => ({
        [spoken(line)]: bothEnds(line.text, BEFORE_CHARACTERS),
      })),
    };
    const items = itemsOf(request);
    const groups = askedTogether(
      items,
      JUDGMENT_DATA_MAXIMUM_BYTES - judgmentDataBytes({ ...talk, items: [] }),
    );
    const answered = await Promise.all(
      groups.map(async (group) => {
        try {
          const answers = await this.#judge.judgeEach(
            {
              kind: "recallPick",
              rule: RECALL_PICK_QUESTION.text,
              instructions: RECALL_PICK_EACH.text,
              choices: RECALL_PICK_CHOICES,
              data: { ...talk, items: group.map(({ shown }) => shown) },
              ids: group.map(({ id }) => id),
            },
            signal,
          );
          return group.filter(({ id }) => answers.get(id)?.choice === "needed");
        } catch (error) {
          if (error instanceof JudgmentFailure && error.code !== "CANCELLED") return undefined;
          throw error;
        }
      }),
    );
    const needed = answered.flatMap((group) => group ?? []);
    const sourcesOf = (kind: Item["kind"]) =>
      new Set(needed.filter((item) => item.kind === kind).map(({ source }) => source));
    return Object.freeze({
      memories: sourcesOf("memories"),
      turns: sourcesOf("turns"),
      complete: !answered.includes(undefined),
    });
  }
}
