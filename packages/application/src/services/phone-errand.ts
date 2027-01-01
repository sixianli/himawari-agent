import {
  PHONE_ERRAND_AGAIN,
  PHONE_ERRAND_ASKED,
  PHONE_ERRAND_WORDS,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";

export const PHONE_ERRAND_ACTION = "phone_apps.look_up";
export const PHONE_APP_TARGET = "phone-app";
export const PHONE_ERRAND_APP_CHARACTERS = 60;
export const PHONE_ERRAND_GOAL_CHARACTERS = 1_000;
export const PHONE_ERRAND_MINUTES_AT_MOST = 10;
export const PHONE_ERRAND_STEPS_AT_ONCE = 6;
export const PHONE_ERRAND_STEPS_KEPT = 200;
export const PHONE_ERRAND_WORDS_AT_MOST = 600;
export const PHONE_ERRAND_NOTE_CHARACTERS = 300;
export const PHONE_ERRAND_ANSWER_CHARACTERS = 6_000;
export const PHONE_ERRAND_TYPED_CHARACTERS = 200;
export const PHONE_ERRAND_PICTURE_SIDE = 4_096;

export const PHONE_ERRAND_STEP_OUTCOMES = [
  "changed",
  "nothing_changed",
  "no_reply",
  "refused",
] as const;
export type PhoneErrandStepOutcome = (typeof PHONE_ERRAND_STEP_OUTCOMES)[number];

export const PHONE_ERRAND_LAST = ["worked", "no_effect", "wrong", "none"] as const;
export type PhoneErrandLast = (typeof PHONE_ERRAND_LAST)[number];

export const PHONE_ERRAND_STUCK = ["needs_owner", "would_change", "not_allowed", "cannot"] as const;
export type PhoneErrandStuck = (typeof PHONE_ERRAND_STUCK)[number];

export interface PhoneErrandWord {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PhoneErrandDone {
  readonly note: string;
  readonly outcome: PhoneErrandStepOutcome;
  readonly detail: string | null;
}

export interface PhoneErrandView {
  readonly width: number;
  readonly height: number;
  readonly words: readonly PhoneErrandWord[];
  readonly done: readonly PhoneErrandDone[];
}

export type PhoneErrandSpot = readonly [number, number];
export type PhoneErrandBox = readonly [number, number, number, number];

export type PhoneErrandMove =
  | { readonly do: "tap"; readonly at: PhoneErrandSpot }
  | { readonly do: "hold"; readonly at: PhoneErrandSpot; readonly seconds: number }
  | {
      readonly do: "swipe";
      readonly from: PhoneErrandSpot;
      readonly to: PhoneErrandSpot;
    }
  | { readonly do: "type"; readonly text: string }
  | { readonly do: "enter" }
  | { readonly do: "home" };

export type PhoneErrandDecision =
  | {
      readonly kind: "steps";
      readonly last: PhoneErrandLast;
      readonly risky: readonly PhoneErrandBox[];
      readonly steps: readonly PhoneErrandMove[];
      readonly note: string;
    }
  | { readonly kind: "answer"; readonly last: PhoneErrandLast; readonly answer: string }
  | {
      readonly kind: "stuck";
      readonly last: PhoneErrandLast;
      readonly why: PhoneErrandStuck;
      readonly words: string;
    };

export const PHONE_ERRAND_ENDS = [
  "finished",
  "ownerStopped",
  "ownerTouched",
  "phoneCall",
  "locked",
  "recordingStopped",
  "notShared",
  "boardGone",
  "handNotFelt",
  "noEffect",
  "typedWrong",
  "noPictures",
  "noAnswer",
  "notCovered",
  "outOfTime",
] as const;
export type PhoneErrandEnd = (typeof PHONE_ERRAND_ENDS)[number];

export const PHONE_ERRAND_REFUSALS = [
  "oldPicture",
  "screenChanged",
  "targetChanged",
  "sideways",
  "outOfReach",
  "nearRiskyButton",
  "sameSpotAgain",
  "unclearRequest",
] as const;
export type PhoneErrandRefusal = (typeof PHONE_ERRAND_REFUSALS)[number];

export interface PhoneErrandNumbers {
  readonly end: PhoneErrandEnd;
  readonly appVersion: string;
  readonly boardVersion: string | null;
  readonly looks: number;
  readonly taps: number;
  readonly hits: number;
  readonly unheard: number;
  readonly slowestTapMs: number;
  readonly slowestLookMs: number;
  readonly longestPictureGapMs: number;
  readonly refusals: Readonly<Partial<Record<PhoneErrandRefusal, number>>>;
  readonly why?: string;
  readonly fault?: string;
}

export class PhoneErrandUnreadable extends Error {
  readonly problem: string;

  constructor(problem: string) {
    super("PHONE_ERRAND_UNREADABLE");
    this.problem = problem;
    this.name = "PhoneErrandUnreadable";
  }
}

const SCALE = 1_000;
const SWIPES: Readonly<Record<string, readonly [PhoneErrandSpot, PhoneErrandSpot]>> = Object.freeze(
  {
    up: [
      [0.5, 0.72],
      [0.5, 0.3],
    ],
    down: [
      [0.5, 0.35],
      [0.5, 0.77],
    ],
    left: [
      [0.82, 0.5],
      [0.18, 0.5],
    ],
    right: [
      [0.18, 0.5],
      [0.82, 0.5],
    ],
  },
);
const VERSION = /^[\w .()+-]{1,60}$/u;
const COUNTED = [
  "looks",
  "taps",
  "hits",
  "unheard",
  "slowestTapMs",
  "slowestLookMs",
  "longestPictureGapMs",
] as const;
const COUNT_AT_MOST = 10_000_000;
const OUTCOME_WORDS: Readonly<Record<PhoneErrandStepOutcome, string>> = Object.freeze({
  changed: "画面变了",
  nothing_changed: "画面没变",
  no_reply: "没听到板子回话，不知道点没点成，先看画面",
  refused: "手机没照做",
});
const REFUSAL_WORDS: Readonly<Record<PhoneErrandRefusal, string>> = Object.freeze({
  oldPicture: "图旧了",
  screenChanged: "画面在你看的时候变了",
  targetChanged: "要点的地方变了或一直在动",
  sideways: "手机横过来了",
  outOfReach: "点在状态栏、灵动岛或最底下，点不了",
  nearRiskyButton: "离你标出的危险按钮太近",
  sameSpotAgain: "刚点过这里没反应，不再点",
  unclearRequest: "这一步写得不对",
});

const plain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown, least: number, most: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= least && value <= most;
const only = (value: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const spoken = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && [...value].length <= most;

export function parsePhoneErrandView(value: unknown): PhoneErrandView | null {
  if (!plain(value) || !only(value, ["width", "height", "words", "done"])) return null;
  const { width, height, words, done } = value;
  if (
    !whole(width, 1, PHONE_ERRAND_PICTURE_SIDE) ||
    !whole(height, 1, PHONE_ERRAND_PICTURE_SIDE) ||
    !Array.isArray(words) ||
    words.length > PHONE_ERRAND_WORDS_AT_MOST ||
    !Array.isArray(done) ||
    done.length > PHONE_ERRAND_STEPS_KEPT
  )
    return null;
  const wordsFine = words.every(
    (word) =>
      plain(word) &&
      only(word, ["text", "x", "y", "width", "height"]) &&
      typeof word["text"] === "string" &&
      [...word["text"]].length <= PHONE_ERRAND_NOTE_CHARACTERS &&
      whole(word["x"], 0, width) &&
      whole(word["y"], 0, height) &&
      whole(word["width"], 1, width) &&
      whole(word["height"], 1, height),
  );
  const doneFine = done.every(
    (step) =>
      plain(step) &&
      only(step, ["note", "outcome", "detail"]) &&
      spoken(step["note"], PHONE_ERRAND_NOTE_CHARACTERS) &&
      (PHONE_ERRAND_STEP_OUTCOMES as readonly unknown[]).includes(step["outcome"]) &&
      (step["detail"] === null || spoken(step["detail"], PHONE_ERRAND_NOTE_CHARACTERS)),
  );
  return wordsFine && doneFine ? (value as unknown as PhoneErrandView) : null;
}

export function parsePhoneErrandNumbers(value: unknown): PhoneErrandNumbers | null {
  const named = ["end", "appVersion", "boardVersion", "refusals", "why", "fault"];
  if (!plain(value) || !only(value, [...named, ...COUNTED])) return null;
  const { end, appVersion, boardVersion, refusals, why, fault } = value;
  const version = (said: unknown) => typeof said === "string" && VERSION.test(said);
  const fine =
    (PHONE_ERRAND_ENDS as readonly unknown[]).includes(end) &&
    version(appVersion) &&
    (boardVersion === null || version(boardVersion)) &&
    [why, fault].every((said) => said === undefined || version(said)) &&
    COUNTED.every((name) => whole(value[name], 0, COUNT_AT_MOST)) &&
    (value["hits"] as number) <= (value["taps"] as number) &&
    plain(refusals) &&
    only(refusals, PHONE_ERRAND_REFUSALS) &&
    Object.values(refusals).every((count) => whole(count, 0, COUNT_AT_MOST));
  return fine ? (value as unknown as PhoneErrandNumbers) : null;
}

export function phoneErrandAsked(
  task: { readonly app: string; readonly goal: string },
  done: readonly PhoneErrandDone[],
): string {
  return renderPrompt(PHONE_ERRAND_ASKED, {
    app: task.app,
    goal: task.goal,
    done:
      done.length === 0
        ? "还没有"
        : done
            .map(({ note, outcome, detail }, index) => {
              const why = (REFUSAL_WORDS as Readonly<Record<string, string>>)[detail ?? ""];
              return `${index + 1}. ${note}（${OUTCOME_WORDS[outcome]}${why ? `：${why}` : ""}）`;
            })
            .join("\n"),
  });
}

export function phoneErrandWords(view: PhoneErrandView, problem: string | null): string {
  const { width, height, words } = view;
  return renderPrompt(PHONE_ERRAND_WORDS, {
    words:
      words.length === 0
        ? "没有认出字"
        : words
            .map((word, index) => {
              const across = Math.round(((word.x + word.width / 2) / width) * SCALE);
              const down = Math.round(((word.y + word.height / 2) / height) * SCALE);
              return `${index + 1} [${across},${down}] ${word.text}`;
            })
            .join("\n"),
    problem: problem === null ? "" : renderPrompt(PHONE_ERRAND_AGAIN, { problem }),
  });
}

function wrong(problem: string): never {
  throw new PhoneErrandUnreadable(problem);
}

function objectIn(answer: string): Readonly<Record<string, unknown>> {
  const from = answer.indexOf("{");
  const to = answer.lastIndexOf("}");
  let value: unknown;
  try {
    value = JSON.parse(answer.slice(from, to + 1));
  } catch {
    return wrong("不是一个完整的 JSON");
  }
  return plain(value) ? value : wrong("不是一个完整的 JSON");
}

function wordAt(view: PhoneErrandView, number: unknown): PhoneErrandWord {
  if (!whole(number, 1, view.words.length)) return wrong("word 写了没有的编号");
  return view.words[number - 1] as PhoneErrandWord;
}

function share(value: unknown): number {
  return typeof value === "number" && value >= 0 && value <= SCALE
    ? value / SCALE
    : wrong("位置要写 0 到 1000 的数");
}

function spotOf(view: PhoneErrandView, step: Readonly<Record<string, unknown>>): PhoneErrandSpot {
  const { word, at } = step;
  if (word !== undefined) {
    const { x, y, width, height } = wordAt(view, word);
    return [(x + width / 2) / view.width, (y + height / 2) / view.height];
  }
  if (!Array.isArray(at) || at.length !== 2) return wrong("点和按住要写 word 或 at");
  return [share(at[0]), share(at[1])];
}

function boxOf(view: PhoneErrandView, risky: unknown): PhoneErrandBox {
  if (!plain(risky)) return wrong("risky 里每一项要写 word 或 box");
  if (risky["word"] !== undefined) {
    const { x, y, width, height } = wordAt(view, risky["word"]);
    return [
      x / view.width,
      y / view.height,
      Math.min(1, (x + width) / view.width),
      Math.min(1, (y + height) / view.height),
    ];
  }
  const { box } = risky;
  if (!Array.isArray(box) || box.length !== 4) return wrong("risky 里每一项要写 word 或 box");
  const [left, top, right, bottom] = box.map(share) as [number, number, number, number];
  return left < right && top < bottom ? [left, top, right, bottom] : wrong("box 的四个数反了");
}

function moveOf(view: PhoneErrandView, step: unknown): PhoneErrandMove {
  if (!plain(step)) return wrong("steps 里每一步要写 do");
  switch (step["do"]) {
    case "tap":
      return { do: "tap", at: spotOf(view, step) };
    case "hold": {
      const { seconds } = step;
      return typeof seconds === "number" && seconds >= 0.5 && seconds <= 3
        ? { do: "hold", at: spotOf(view, step), seconds }
        : wrong("hold 的 seconds 要在 0.5 到 3 之间");
    }
    case "swipe": {
      const swipe = SWIPES[String(step["to"])];
      return swipe
        ? { do: "swipe", from: swipe[0], to: swipe[1] }
        : wrong("swipe 的 to 要写 up、down、left 或 right");
    }
    case "type":
      return spoken(step["text"], PHONE_ERRAND_TYPED_CHARACTERS) && !/[\p{Cc}]/u.test(step["text"])
        ? { do: "type", text: step["text"] }
        : wrong(`type 的 text 要有字、不能换行、最多 ${PHONE_ERRAND_TYPED_CHARACTERS} 个字`);
    case "enter":
      return { do: "enter" };
    case "home":
      return { do: "home" };
    default:
      return wrong("steps 里的 do 要写 tap、hold、swipe、type、enter 或 home");
  }
}

export function readPhoneErrandDecision(
  answer: string,
  view: PhoneErrandView,
): PhoneErrandDecision {
  const said = objectIn(answer);
  const last = said["last"];
  if (!(PHONE_ERRAND_LAST as readonly unknown[]).includes(last))
    return wrong("last 要写 worked、no_effect、wrong 或 none");
  const told = last as PhoneErrandLast;
  const { finish, steps, where, changes, risky, note } = said;
  if (finish !== undefined) {
    if (steps !== undefined) return wrong("finish 和 steps 只能写一个");
    if (!plain(finish)) return wrong("finish 里要写 answer，或者 stuck 和 why");
    if (spoken(finish["answer"], PHONE_ERRAND_ANSWER_CHARACTERS))
      return { kind: "answer", last: told, answer: finish["answer"].trim() };
    if (
      spoken(finish["stuck"], PHONE_ERRAND_ANSWER_CHARACTERS) &&
      (PHONE_ERRAND_STUCK as readonly unknown[]).includes(finish["why"])
    )
      return {
        kind: "stuck",
        last: told,
        why: finish["why"] as PhoneErrandStuck,
        words: finish["stuck"].trim(),
      };
    return wrong("finish 里要写 answer，或者 stuck 和 why");
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > PHONE_ERRAND_STEPS_AT_ONCE)
    return wrong(`steps 要有 1 到 ${PHONE_ERRAND_STEPS_AT_ONCE} 步`);
  if (typeof changes !== "boolean") return wrong("changes 要写 true 或 false");
  if (where !== "home" && where !== "app" && where !== "other")
    return wrong("where 要写 home、app 或 other");
  if (!Array.isArray(risky)) return wrong("risky 要写成数组，没有就写空数组");
  if (typeof note !== "string" || note.trim() === "") return wrong("note 要写一句话");
  const noted = [...note.trim()].slice(0, PHONE_ERRAND_NOTE_CHARACTERS).join("");
  if (changes) return { kind: "stuck", last: told, why: "would_change", words: noted };
  const moves = steps.map((step) => moveOf(view, step));
  if (where === "other" && moves.some((move) => move.do !== "home"))
    return wrong("现在在别的 App 里，只能用 home 回主屏幕");
  return {
    kind: "steps",
    last: told,
    risky: risky.map((one) => boxOf(view, one)),
    steps: moves,
    note: noted,
  };
}
