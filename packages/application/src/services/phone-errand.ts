import {
  PHONE_ERRAND_AGAIN,
  PHONE_ERRAND_ASKED,
  PHONE_ERRAND_CHECKED,
  PHONE_ERRAND_ROUTES,
  PHONE_ERRAND_WORDS,
  renderPrompt,
  TOOL_RESULT_PHONE_ERRAND_LEFT,
  TOOL_RESULT_PHONE_ERRAND_SAY,
} from "@himawari-agent/prompt-catalog";

export const PHONE_ERRAND_ACTION = "phone_apps.look_up";
export const PHONE_APP_TARGET = "phone-app-until-payment";
export const PHONE_ERRAND_APP_CHARACTERS = 60;
export const PHONE_ERRAND_GOAL_CHARACTERS = 1_000;
export const PHONE_ERRAND_MINUTES_AT_MOST = 10;
export const PHONE_ERRAND_STEPS_AT_ONCE = 6;
export const PHONE_ERRAND_STEPS_KEPT = 200;
export const PHONE_ERRAND_WORDS_AT_MOST = 600;
export const PHONE_ERRAND_NOTE_CHARACTERS = 300;
export const PHONE_ERRAND_ANSWER_CHARACTERS = 6_000;
export const PHONE_ERRAND_TYPED_CHARACTERS = 200;
export const PHONE_ERRAND_LINK_CHARACTERS = 500;
export const PHONE_ERRAND_ROUTES_OFFERED = 12;
export const PHONE_ERRAND_ROUTE_STEPS = 40;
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

const STUCK_BY_MODEL = ["needs_owner", "would_change", "not_allowed", "cannot"] as const;
export const PHONE_ERRAND_READY = "ready_to_pay";
export const PHONE_ERRAND_STUCK = [...STUCK_BY_MODEL, PHONE_ERRAND_READY, "might_commit"] as const;
export type PhoneErrandStuck = (typeof PHONE_ERRAND_STUCK)[number];
export const PHONE_ERRAND_CHANGES = ["nothing", "undoable", "final"] as const;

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

export const PHONE_ERRAND_ROUTE_MOVES = ["tap", "hold", "swipe", "type", "enter"] as const;

export interface PhoneErrandRouteStep {
  readonly do: (typeof PHONE_ERRAND_ROUTE_MOVES)[number];
  readonly text?: string;
  readonly at?: PhoneErrandSpot;
}

export interface PhoneErrandView {
  readonly width: number;
  readonly height: number;
  readonly words: readonly PhoneErrandWord[];
  readonly done: readonly PhoneErrandDone[];
  readonly routes?: readonly (readonly PhoneErrandRouteStep[])[];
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

export type PhoneErrandWeight = "same_every_time" | "this_time_only" | "changes_something";

export type PhoneErrandDecision =
  | {
      readonly kind: "steps";
      readonly last: PhoneErrandLast;
      readonly risky: readonly PhoneErrandBox[];
      readonly steps: readonly PhoneErrandMove[];
      readonly note: string;
      readonly weight: PhoneErrandWeight;
    }
  | {
      readonly kind: "follow";
      readonly last: PhoneErrandLast;
      readonly route: number;
      readonly count: number;
      readonly typed: readonly string[];
      readonly note: string;
    }
  | { readonly kind: "answer"; readonly last: PhoneErrandLast; readonly answer: string }
  | {
      readonly kind: "stuck";
      readonly last: PhoneErrandLast;
      readonly why: PhoneErrandStuck;
      readonly words: string;
    };

export interface PhoneErrandReading {
  readonly decision: PhoneErrandDecision;
  readonly checkFirst: PhoneErrandSpot | null;
}

export interface PhoneErrandCheck {
  readonly commits: boolean;
  readonly why: string;
}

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
  "touchNotFelt",
  "handOffAim",
  "homeIgnored",
  "turnNotSeen",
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
  "pathChanged",
] as const;
export type PhoneErrandRefusal = (typeof PHONE_ERRAND_REFUSALS)[number];

export interface PhoneErrandStart {
  readonly touches: number;
  readonly offBy: number | null;
  readonly homes: number;
  readonly left: boolean;
  readonly turns: number;
  readonly pictures: number;
  readonly mostChanged: number | null;
}

export const PHONE_ERRAND_TIMES = [
  "wake",
  "share",
  "feel",
  "start",
  "words",
  "cover",
  "ask",
  "hand",
  "wait",
] as const;
export type PhoneErrandTimes = Readonly<Record<(typeof PHONE_ERRAND_TIMES)[number], number>>;

export interface PhoneErrandSharing {
  readonly again: boolean;
  readonly proven: boolean;
  readonly earlierMinutes: number | null;
  readonly earlierErrands: number | null;
  readonly earlierEnd: string | null;
}

export const PHONE_ERRAND_DOORS = ["link", "search", "eyes"] as const;
const SHORTCUTS = ["offered", "walked", "steps", "lost", "realigned", "outOfDate"] as const;
export type PhoneErrandShortcuts = Readonly<
  Record<(typeof SHORTCUTS)[number], number> & { door: (typeof PHONE_ERRAND_DOORS)[number] }
>;

const SCREEN = ["rounds", "slowestArrivalMs", "stillNotices", "unseenTouches"] as const;
export type PhoneErrandScreen = Readonly<Record<(typeof SCREEN)[number], number>>;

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
  readonly start?: PhoneErrandStart;
  readonly card?: string;
  readonly times?: PhoneErrandTimes;
  readonly sharing?: PhoneErrandSharing;
  readonly shortcuts?: PhoneErrandShortcuts;
  readonly screen?: PhoneErrandScreen;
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
  pathChanged: "照走过的路走到一半，画面和上次对不上，停在这里",
});

type PhoneErrandStop = Exclude<PhoneErrandEnd, "finished"> | PhoneErrandStuck | "busy" | "paused";

const STOPPED_WORDS: Readonly<Record<PhoneErrandStop, string>> = Object.freeze({
  ownerStopped: "用户按了停，或者自己回到了 Himawari",
  ownerTouched: "用户碰了屏幕",
  phoneCall: "来电话了，或者正在通话",
  locked: "手机锁屏了",
  recordingStopped:
    "共享屏幕断了，手机请用户再共享一次，没等到。用户再说一遍，就会重新共享、接着办",
  notShared: "还没开始：用户没点共享屏幕，或者离开了 Himawari",
  boardGone: "板子没连上，或者中途断了",
  handNotFelt:
    "板子连上了，开头试着翻一页主屏幕，没看到画面跟着动。这一版 App 分不清是哪一步没成，不要猜，也不要请用户改设置；请用户把 Himawari 更新到最新版再试",
  touchNotFelt:
    "板子连上了，也在 Himawari 自己的窗口里点了三下，但手机没把它当成手指。最常见的原因是 Zoom 没开：请用户看 Settings › Accessibility › Zoom 是不是开着，Zoom Region 是不是 Full Screen Zoom，倍数留在 1。用户说已经开着，就不是用户的问题，是板子程序要修",
  handOffAim:
    "手机收到了手指，但落点偏了，所以没有往下做。最常见的原因是 Zoom 正放大着：请用户三根手指双击屏幕回到 1 倍",
  homeIgnored: "手指是好的，但按了三次回主屏幕，手机都没退回去。这是程序的毛病，用户不用改任何设置",
  turnNotSeen:
    "手指和回主屏幕都是好的，但翻页时程序没看出画面在动。这是程序的毛病，用户不用改任何设置",
  noEffect: "连着三次点了没反应",
  typedWrong: "打出来的字不对",
  noPictures:
    "共享的屏幕画面断了，手机自己接了几次也没接回来。这是程序的毛病，用户不用改任何设置；再说一遍，就会重新共享、再办一次",
  noAnswer: "服务器没答上下一步怎么做",
  notCovered: "没法确认画面里有没有密码，所以画面没有发出去",
  outOfTime: "到时间了",
  busy: "已经有一件事正在用手机",
  paused: "连着两次因为同一个原因停下，先不再走这条路",
  needs_owner: "接下来要登录、输密码、付款或过验证，只能用户自己来",
  would_change: "再往下就会改动东西，或者做了收不回来，所以没有做",
  ready_to_pay: "已经停在付款页，等用户自己点付款",
  might_commit: "再点一下可能当场就扣钱或提交，所以没有点，由用户自己看",
  not_allowed: "这个 App 不许自动操作",
  cannot: "找不到、打不开或者看不清",
});
const LAST_TAP_LEFT: ReadonlySet<unknown> = new Set([PHONE_ERRAND_READY, "might_commit"]);
const LEFT_TO_OWNER: ReadonlySet<unknown> = new Set([
  ...LAST_TAP_LEFT,
  "needs_owner",
  "would_change",
  "ownerStopped",
  "ownerTouched",
]);
const WAITS_FOR_OWNER = "waits_for_user";
const UNKNOWN_STOP = "停下了，原因没有记下来，不要猜";
const NOTHING_DONE = "还没进到 App 里，什么都没动，没有下单也没有付款";
const UNKNOWN_BOARD = "为什么没连上还不清楚，不要猜";
const BOARD_WORDS: Readonly<Record<string, string>> = Object.freeze({
  bluetoothOff: "手机蓝牙没开",
  bluetoothNotAllowed: "没允许 Himawari 用蓝牙",
  notFound: "附近没找到板子，先看它通电没有",
  dropped: "找到了板子，但连上又断开",
  notPaired: "手机和板子没配对好：请用户到 Settings › Bluetooth 忽略旧的 Himawari Hand，再连一次",
  noCommands: "连上了，但板子没交出可用的功能，是板子程序的毛病",
  noReply: "连上了，但板子不回话",
  oldProgram: "板子听不懂，要给板子换程序",
  leftWhileConnecting: "还在连的时候就停了",
});

const plain = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown, least: number, most: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= least && value <= most;
const only = (value: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const spoken = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && [...value].length <= most;

function readsAsRoute(route: unknown): boolean {
  return (
    Array.isArray(route) &&
    route.length > 0 &&
    route.length <= PHONE_ERRAND_ROUTE_STEPS &&
    route.every(
      (step) =>
        plain(step) &&
        only(step, ["do", "text", "at"]) &&
        (PHONE_ERRAND_ROUTE_MOVES as readonly unknown[]).includes(step["do"]) &&
        (step["text"] === undefined || spoken(step["text"], PHONE_ERRAND_NOTE_CHARACTERS)) &&
        (step["at"] === undefined || readsAsSpot(step["at"])),
    )
  );
}

const readsAsSpot = (value: unknown): value is PhoneErrandSpot =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((part) => typeof part === "number" && part >= 0 && part <= 1);

export function parsePhoneErrandView(value: unknown): PhoneErrandView | null {
  if (!plain(value) || !only(value, ["width", "height", "words", "done", "routes"])) return null;
  const { width, height, words, done, routes } = value;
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
  const routesFine =
    routes === undefined ||
    (Array.isArray(routes) &&
      routes.length <= PHONE_ERRAND_ROUTES_OFFERED &&
      routes.every(readsAsRoute));
  return wordsFine && doneFine && routesFine ? (value as unknown as PhoneErrandView) : null;
}

function readsAsStart(value: unknown): value is PhoneErrandStart {
  const counted = ["touches", "homes", "turns", "pictures"];
  const measured = ["offBy", "mostChanged"];
  return (
    plain(value) &&
    only(value, [...counted, ...measured, "left"]) &&
    typeof value["left"] === "boolean" &&
    counted.every((name) => whole(value[name], 0, COUNT_AT_MOST)) &&
    measured.every((name) => value[name] === null || whole(value[name], 0, COUNT_AT_MOST))
  );
}

const version = (said: unknown) => typeof said === "string" && VERSION.test(said);

function readsAsTimes(value: unknown): value is PhoneErrandTimes {
  return (
    plain(value) &&
    only(value, PHONE_ERRAND_TIMES) &&
    PHONE_ERRAND_TIMES.every((name) => whole(value[name], 0, COUNT_AT_MOST))
  );
}

function readsAsSharing(value: unknown): value is PhoneErrandSharing {
  const earlier = ["earlierMinutes", "earlierErrands"];
  return (
    plain(value) &&
    only(value, ["again", "proven", ...earlier, "earlierEnd"]) &&
    typeof value["again"] === "boolean" &&
    typeof value["proven"] === "boolean" &&
    earlier.every((name) => value[name] === null || whole(value[name], 0, COUNT_AT_MOST)) &&
    (value["earlierEnd"] === null || version(value["earlierEnd"]))
  );
}

function readsAsShortcuts(value: unknown): value is PhoneErrandShortcuts {
  return (
    plain(value) &&
    only(value, ["door", ...SHORTCUTS]) &&
    (PHONE_ERRAND_DOORS as readonly unknown[]).includes(value["door"]) &&
    SHORTCUTS.every((name) => whole(value[name], 0, COUNT_AT_MOST))
  );
}

function readsAsScreen(value: unknown): value is PhoneErrandScreen {
  return (
    plain(value) &&
    only(value, SCREEN) &&
    SCREEN.every((name) => whole(value[name], 0, COUNT_AT_MOST))
  );
}

export function parsePhoneErrandNumbers(value: unknown): PhoneErrandNumbers | null {
  const named = [
    "end",
    "appVersion",
    "boardVersion",
    "refusals",
    "why",
    "fault",
    "start",
    "card",
    "times",
    "sharing",
    "shortcuts",
    "screen",
  ];
  if (!plain(value) || !only(value, [...named, ...COUNTED])) return null;
  const { end, appVersion, boardVersion, refusals, why, fault, start, card, times } = value;
  const { sharing, shortcuts, screen } = value;
  const fine =
    (PHONE_ERRAND_ENDS as readonly unknown[]).includes(end) &&
    version(appVersion) &&
    (boardVersion === null || version(boardVersion)) &&
    [why, fault, card].every((said) => said === undefined || version(said)) &&
    (start === undefined || readsAsStart(start)) &&
    (times === undefined || readsAsTimes(times)) &&
    (sharing === undefined || readsAsSharing(sharing)) &&
    (shortcuts === undefined || readsAsShortcuts(shortcuts)) &&
    (screen === undefined || readsAsScreen(screen)) &&
    COUNTED.every((name) => whole(value[name], 0, COUNT_AT_MOST)) &&
    (value["hits"] as number) <= (value["taps"] as number) &&
    plain(refusals) &&
    only(refusals, PHONE_ERRAND_REFUSALS) &&
    Object.values(refusals).every((count) => whole(count, 0, COUNT_AT_MOST));
  return fine ? (value as unknown as PhoneErrandNumbers) : null;
}

const wordsFor = (words: Readonly<Record<string, string>>, code: unknown): string | undefined =>
  typeof code === "string" && Object.hasOwn(words, code) ? words[code] : undefined;

export function phoneErrandTold(
  evidence: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const { done, ...others } = evidence;
  if (!plain(done)) return evidence;
  const { stopped, why, ...rest } = done;
  const say = TOOL_RESULT_PHONE_ERRAND_SAY.text;
  if (stopped === undefined) return { ...others, done: { ...done, note: say } };
  const note = LAST_TAP_LEFT.has(stopped) ? `${TOOL_RESULT_PHONE_ERRAND_LEFT.text}${say}` : say;
  const told = { ...others, ...(LEFT_TO_OWNER.has(stopped) ? { [WAITS_FOR_OWNER]: true } : {}) };
  if (stopped === PHONE_ERRAND_READY) {
    const { words, ...steps } = rest;
    return { ...told, done: { ready: words, ...steps, note } };
  }
  const because =
    wordsFor(BOARD_WORDS, why) ??
    wordsFor(STOPPED_WORDS, why) ??
    (stopped === "boardGone" ? UNKNOWN_BOARD : undefined);
  return {
    ...told,
    done: {
      stopped: wordsFor(STOPPED_WORDS, stopped) ?? UNKNOWN_STOP,
      ...(because === undefined ? {} : { because }),
      ...rest,
      ...(Array.isArray(rest["steps"]) && rest["steps"].length === 0
        ? { steps: NOTHING_DONE }
        : {}),
      note,
    },
  };
}

function evidenceIn(output: string): Readonly<Record<string, unknown>> {
  const from = output.indexOf("{");
  const to = output.lastIndexOf("}");
  let value: unknown;
  try {
    value = JSON.parse(output.slice(from, to + 1));
  } catch {
    return {};
  }
  const evidence = plain(value) ? value["evidence"] : undefined;
  return plain(evidence) ? evidence : {};
}

export function phoneErrandAwaitsPayment(output: string): boolean {
  const { done } = evidenceIn(output);
  return plain(done) && typeof done["ready"] === "string";
}

export function deviceActionLeftToOwner(output: string): boolean {
  return evidenceIn(output)[WAITS_FOR_OWNER] === true;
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

export function phoneErrandChecked(
  task: { readonly app: string; readonly goal: string },
  spot: PhoneErrandSpot,
  note: string,
): string {
  return renderPrompt(PHONE_ERRAND_CHECKED, {
    app: task.app,
    goal: task.goal,
    spot: `[${spot.map((part) => Math.round(part * SCALE)).join(",")}]`,
    note,
  });
}

const WAYS: Readonly<Record<string, string>> = Object.freeze({
  tap: "点",
  hold: "按住",
  swipe: "滑一下",
  type: "打字",
  enter: "按回车",
});

function routeTold(route: readonly PhoneErrandRouteStep[]): string {
  return route
    .map(({ do: move, text, at }, index) => {
      const spot = at?.map((part) => Math.round(part * SCALE)).join(",");
      const aim = text === undefined ? (spot ? `[${spot}] 没有字的地方` : "") : `“${text}”`;
      return `(${index + 1}) ${WAYS[move]}${aim}`;
    })
    .join(" → ");
}

function routesTold({ routes = [] }: PhoneErrandView): string {
  if (routes.length === 0) return "";
  const told = routes.map((route, index) => `${index + 1}. ${routeTold(route)}`).join("\n");
  return renderPrompt(PHONE_ERRAND_ROUTES, { routes: told });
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
    routes: routesTold(view),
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
      return { do: "type", text: typable(step["text"]) };
    case "enter":
      return { do: "enter" };
    case "home":
      return { do: "home" };
    default:
      return wrong("steps 里的 do 要写 tap、hold、swipe、type、enter 或 home");
  }
}

export function readPhoneErrandCheck(answer: string): PhoneErrandCheck {
  const { commits, why } = objectIn(answer);
  if (typeof commits !== "boolean") return wrong("commits 要写 true 或 false");
  if (typeof why !== "string" || why.trim() === "") return wrong("why 要写一句话");
  return { commits, why: [...why.trim()].slice(0, PHONE_ERRAND_NOTE_CHARACTERS).join("") };
}

function finished(finish: unknown, last: PhoneErrandLast): PhoneErrandDecision {
  const missing = "finish 里要写 answer、ready，或者 stuck 和 why";
  if (!plain(finish)) return wrong(missing);
  const { answer, ready, stuck, why } = finish;
  if (spoken(answer, PHONE_ERRAND_ANSWER_CHARACTERS))
    return { kind: "answer", last, answer: answer.trim() };
  if (spoken(ready, PHONE_ERRAND_ANSWER_CHARACTERS))
    return { kind: "stuck", last, why: PHONE_ERRAND_READY, words: ready.trim() };
  if (
    spoken(stuck, PHONE_ERRAND_ANSWER_CHARACTERS) &&
    (STUCK_BY_MODEL as readonly unknown[]).includes(why)
  )
    return { kind: "stuck", last, why: why as PhoneErrandStuck, words: stuck.trim() };
  return wrong(missing);
}

function followed(
  view: PhoneErrandView,
  follow: unknown,
  note: string,
  last: PhoneErrandLast,
): PhoneErrandDecision {
  const routes = view.routes ?? [];
  if (!plain(follow) || !whole(follow["route"], 1, routes.length))
    return wrong("follow 的 route 要写给出来的路的编号");
  const route = routes[follow["route"] - 1] as readonly PhoneErrandRouteStep[];
  const { upTo = route.length, typed = [] } = follow;
  if (!whole(upTo, 1, route.length)) return wrong(`follow 的 upTo 要在 1 到 ${route.length} 之间`);
  const typings = route.slice(0, upTo).filter((step) => step.do === "type").length;
  if (!Array.isArray(typed) || typed.length !== typings)
    return wrong(`follow 的 typed 要写 ${typings} 段字，那几步每次打字一段`);
  return {
    kind: "follow",
    last,
    route: follow["route"] - 1,
    count: upTo,
    typed: typed.map(typable),
    note,
  };
}

function typable(text: unknown): string {
  return spoken(text, PHONE_ERRAND_TYPED_CHARACTERS) && !/[\p{Cc}]/u.test(text)
    ? text
    : wrong(`要打的字要有字、不能换行、最多 ${PHONE_ERRAND_TYPED_CHARACTERS} 个字`);
}

function noted(note: unknown): string {
  if (typeof note !== "string" || note.trim() === "") return wrong("note 要写一句话");
  return [...note.trim()].slice(0, PHONE_ERRAND_NOTE_CHARACTERS).join("");
}

export function readPhoneErrandDecision(answer: string, view: PhoneErrandView): PhoneErrandReading {
  const said = objectIn(answer);
  const last = said["last"];
  if (!(PHONE_ERRAND_LAST as readonly unknown[]).includes(last))
    return wrong("last 要写 worked、no_effect、wrong 或 none");
  const told = last as PhoneErrandLast;
  const { finish, follow, steps, where, changes, risky, fixed } = said;
  if (finish !== undefined) {
    if (steps !== undefined) return wrong("finish 和 steps 只能写一个");
    return { decision: finished(finish, told), checkFirst: null };
  }
  if (follow !== undefined) {
    if (steps !== undefined) return wrong("follow 和 steps 只能写一个");
    return { decision: followed(view, follow, noted(said["note"]), told), checkFirst: null };
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > PHONE_ERRAND_STEPS_AT_ONCE)
    return wrong(`steps 要有 1 到 ${PHONE_ERRAND_STEPS_AT_ONCE} 步`);
  if (!(PHONE_ERRAND_CHANGES as readonly unknown[]).includes(changes))
    return wrong("changes 要写 nothing、undoable 或 final");
  if (where !== "home" && where !== "app" && where !== "other")
    return wrong("where 要写 home、app 或 other");
  if (!Array.isArray(risky)) return wrong("risky 要写成数组，没有就写空数组");
  const note = noted(said["note"]);
  if (changes === "final")
    return {
      decision: { kind: "stuck", last: told, why: "would_change", words: note },
      checkFirst: null,
    };
  const moves = steps.map((step) => moveOf(view, step));
  if (where === "other" && moves.some((move) => move.do !== "home"))
    return wrong("现在在别的 App 里，只能用 home 回主屏幕");
  const [first] = moves;
  if (changes === "undoable" && (moves.length !== 1 || first?.do !== "tap"))
    return wrong("changes 是 undoable 时，steps 里只能有一步 tap");
  return {
    decision: {
      kind: "steps",
      last: told,
      risky: risky.map((one) => boxOf(view, one)),
      steps: moves,
      note,
      weight:
        changes === "undoable"
          ? "changes_something"
          : fixed === true
            ? "same_every_time"
            : "this_time_only",
    },
    checkFirst: changes === "undoable" && first?.do === "tap" ? first.at : null,
  };
}
