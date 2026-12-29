import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import type { ScreenContext } from "./context.js";
import {
  EVAL_QUESTION_KINDS,
  type EvalQuestion,
  type EvalQuestionKind,
  type EvalRound,
  type EvalVoidReason,
} from "./eval-rounds.js";
import { row, stamp } from "./format.js";
import { type Finding, section, verdict } from "./say.js";

const MAIN_SUITE = "recall-pick";
const FORMER_SUITE = "memory-retrieval";
const GRADER_SUITES: ReadonlySet<string> = new Set(["answer-graders"]);
const KIND_JOINER = "|";
const STRETCHES_SHOWN = 5;

const QUESTION_KINDS: Readonly<Record<EvalQuestionKind, string>> = {
  direct: "直接问",
  inferential: "没直说，要自己联想",
  unrelated: "不相关，别翻出来",
};

const VOID_REASONS: Readonly<Record<EvalVoidReason, string>> = {
  quota: "套餐额度用完，题没答完，不算成绩",
};

const NAMED_BY_ID = /^(?:该找回 |不该找回任何记忆，)/u;

const HISTORY_ROUNDS = 5;

export type QuestionKind = "new" | "flaky" | "broke" | "always";

const KIND_LABELS: Readonly<Record<QuestionKind, string>> = {
  new: "这一版新错",
  flaky: "时对时错",
  broke: "前几版弄坏的",
  always: "一直错",
};
const KIND_ORDER: readonly QuestionKind[] = ["new", "flaky", "broke", "always"];

export interface SuiteStanding {
  readonly suite: string;
  readonly name: string;
  readonly latest: EvalRound;
  readonly previous: EvalRound | null;
  readonly questionsChanged: boolean;
  readonly history: readonly EvalRound[];
  readonly comparable: readonly EvalRound[];
  readonly newlyWrong: readonly EvalQuestion[];
  readonly regressed: boolean;
  readonly voided: readonly EvalRound[];
}

function roundsBySuite(rounds: readonly EvalRound[]): Map<string, EvalRound[]> {
  const bySuite = new Map<string, EvalRound[]>();
  for (const round of rounds)
    bySuite.set(round.suite, [...(bySuite.get(round.suite) ?? []), round]);
  return bySuite;
}

function scored(rounds: readonly EvalRound[]): EvalRound[] {
  return rounds.filter((round) => round.voided === null);
}

function standingOf(suite: string, sittings: readonly EvalRound[]): SuiteStanding | null {
  const rounds = scored(sittings);
  const latest = rounds[rounds.length - 1];
  const name = rounds.findLast((round) => round.title !== null)?.title ?? null;
  if (!latest || name === null || GRADER_SUITES.has(suite)) return null;
  const earlier = rounds.slice(0, -1).filter((round) => round.commit !== latest.commit);
  const previousAny = earlier[earlier.length - 1] ?? null;
  const comparable = earlier.filter((round) => round.questionsSha256 === latest.questionsSha256);
  const previous =
    previousAny && previousAny.questionsSha256 === latest.questionsSha256 ? previousAny : null;
  const before = new Map((previous?.questions ?? []).map((entry) => [entry.id, entry.ok]));
  const newlyWrong = (latest.questions ?? []).filter(
    (entry) => !entry.ok && before.get(entry.id) === true,
  );
  const regressed = latest.asksModel
    ? !latest.passed
    : previous !== null &&
      (newlyWrong.length > 0 || (latest.questions === null && previous.passed && !latest.passed));
  return {
    suite,
    name,
    latest,
    previous,
    questionsChanged: previousAny !== null && previous === null,
    comparable: [...comparable, latest],
    history: [...comparable.slice(-(HISTORY_ROUNDS - 1)), latest],
    newlyWrong,
    regressed,
    voided: sittings.filter(
      (round) => round.voided !== null && round.questionsSha256 === latest.questionsSha256,
    ),
  };
}

export function standings(context: ScreenContext): SuiteStanding[] {
  return [...roundsBySuite(context.evalRounds)]
    .map(([suite, rounds]) => standingOf(suite, rounds))
    .filter((standing): standing is SuiteStanding => standing !== null)
    .sort((left, right) => left.name.localeCompare(right.name, "zh"));
}

export function standingsAt(context: ScreenContext, commit: string): SuiteStanding[] {
  return [...roundsBySuite(context.evalRounds)]
    .map(([suite, sittings]) => {
      const rounds = scored(sittings);
      const index = rounds.findLastIndex((round) => round.commit === commit);
      return index < 0 ? null : standingOf(suite, rounds.slice(0, index + 1));
    })
    .filter((standing): standing is SuiteStanding => standing !== null);
}

export function score(round: EvalRound): string {
  if (round.voided !== null) return "没考成";
  if (round.questions === null) return round.passed ? "通过" : "没通过";
  return `${round.questions.filter((entry) => entry.ok).length} / ${round.questions.length}`;
}

export function suiteRow(standing: SuiteStanding): DeveloperRow {
  return row({
    title: standing.name,
    value: score(standing.latest),
    valueTone: standing.regressed ? "red" : "ink",
    open: { screen: "suite", target: standing.suite },
  });
}

function rightCount(round: EvalRound): number {
  return round.questions?.filter((entry) => entry.ok).length ?? 0;
}

function wrongQuestions(round: EvalRound): EvalQuestion[] {
  return round.questions?.filter((entry) => !entry.ok) ?? [];
}

function mainStanding(context: ScreenContext): SuiteStanding | null {
  return standings(context).find((standing) => standing.suite === MAIN_SUITE) ?? null;
}

function kindsOf(round: EvalRound) {
  return EVAL_QUESTION_KINDS.map((kind) => {
    const own = round.questions?.filter((entry) => entry.kind === kind) ?? [];
    return { kind, own, right: own.filter((entry) => entry.ok).length };
  }).filter((entry) => entry.own.length > 0);
}

function currentStandings(context: ScreenContext): SuiteStanding[] {
  return standings(context).filter((standing) => standing.suite !== FORMER_SUITE);
}

function dayOf(context: ScreenContext, at: string): string {
  return stamp(Date.parse(at), context.timeZone).split(" ")[0] ?? "";
}

export function examDay(context: ScreenContext, { recordedAt, stillStandsAt }: EvalRound): string {
  const day = dayOf(context, recordedAt);
  return stillStandsAt === null ? `${day} 考的` : `没有相关改动，沿用 ${day} 的成绩`;
}

export function recallScore(context: ScreenContext) {
  const standing = mainStanding(context);
  const rounds = standing?.comparable.filter((round) => round.questions !== null) ?? [];
  const latest = rounds.at(-1);
  return latest
    ? {
        right: rightCount(latest),
        total: latest.questions?.length ?? 0,
        rounds: rounds.map(rightCount),
        day: examDay(context, latest),
        failed: standing?.regressed === true,
      }
    : null;
}

function failedOf({ name, latest, newlyWrong }: SuiteStanding): string {
  if (latest.asksModel) return `${name}：没过线`;
  return newlyWrong.length
    ? `${name}：${newlyWrong.length} 道题新答错了`
    : `${name}：上一版通过，这一版没通过`;
}

export function recallFinding(context: ScreenContext): Finding {
  const bad = currentStandings(context).filter((standing) => standing.regressed);
  const issues = bad.map((standing) => ({
    level: "bad" as const,
    title: failedOf(standing),
    value: standing.newlyWrong.length ? `${standing.newlyWrong.length} 题` : "没通过",
    detail: null,
    open: { screen: "suite", target: standing.suite } as const,
  }));
  const main = mainStanding(context);
  const latest = main?.latest.questions ? main.latest : null;
  const counts = latest
    ? `${latest.questions?.length ?? 0} 道题答对 ${rightCount(latest)} 道`
    : null;
  const worst = bad[0];
  if (worst)
    return {
      judgement: "bad",
      title: failedOf(worst),
      detail: counts,
      issues,
    };
  if (!latest)
    return { judgement: "unsure", title: "还看不出来：还没有成绩", detail: null, issues };
  const day = examDay(context, latest);
  const wrong = wrongQuestions(latest);
  if (!wrong.length)
    return { judgement: "good", title: `${rightCount(latest)} 道题全答对`, detail: day, issues };
  return { judgement: "good", title: `${counts}，过线`, detail: day, issues };
}

function kindRows(standing: SuiteStanding): DeveloperRow[] {
  const total = standing.latest.questions?.length ?? 0;
  const kinds = kindsOf(standing.latest);
  if (!kinds.length)
    return [
      row({
        title: "没答对的",
        value: `${wrongQuestions(standing.latest).length} / ${total}`,
        open: { screen: "suite", target: standing.suite },
      }),
    ];
  return kinds.map(({ kind, own, right }) => {
    const example = own.find((entry) => !entry.ok) ?? own[0];
    return row({
      title: QUESTION_KINDS[kind],
      value: `${right} / ${own.length}`,
      detail: example?.title ? `例如“${example.title}”` : null,
      bar: { share: right / own.length, swatch: "first" },
      open:
        right < own.length
          ? { screen: "suite", target: `${standing.suite}${KIND_JOINER}${kind}` }
          : null,
    });
  });
}

function stretches(rounds: readonly EvalRound[]) {
  const out: { score: string; rounds: EvalRound[] }[] = [];
  for (const round of rounds) {
    const last = out.at(-1);
    if (last && last.score === score(round)) last.rounds.push(round);
    else out.push({ score: score(round), rounds: [round] });
  }
  return out;
}

function historyRows(context: ScreenContext, standing: SuiteStanding): DeveloperRow[] {
  const day = (round: EvalRound | undefined) => (round ? dayOf(context, round.recordedAt) : "");
  const sittings = [...standing.comparable, ...standing.voided].sort((left, right) =>
    left.recordedAt.localeCompare(right.recordedAt),
  );
  return stretches(sittings)
    .slice(-STRETCHES_SHOWN)
    .reverse()
    .map(({ score: shown, rounds }) => {
      const first = day(rounds[0]);
      const last = day(rounds.at(-1));
      const reason = rounds.at(-1)?.voided ?? null;
      return row({
        title: shown,
        detail: [
          first === last ? first : `${first} 到 ${last}`,
          rounds.length > 1 ? `连着 ${rounds.length} 次一样` : "1 次",
          ...(reason === null ? [] : [VOID_REASONS[reason]]),
        ].join("，"),
      });
    });
}

function scoreChart(standing: SuiteStanding): DeveloperBlock[] {
  const rounds = standing.comparable.filter((round) => round.questions !== null);
  const total = standing.latest.questions?.length ?? 0;
  const first = rounds[0];
  const last = rounds.at(-1);
  if (rounds.length < 2 || !first || !last) return [];
  return [
    {
      kind: "timeline",
      title: "每次考试答对几道",
      header: `${rounds.length} 次`,
      from: Date.parse(first.recordedAt),
      to: Date.parse(last.recordedAt),
      points: rounds.map((round) => ({ t: Date.parse(round.recordedAt), v: rightCount(round) })),
      dots: true,
      minimum: Math.min(Math.floor(total / 2), ...rounds.map(rightCount)),
      maximum: Math.max(1, total),
      target: null,
      redBelow: null,
      redAbove: null,
      format: "count",
      deploys: [],
    },
  ];
}

export function recallScreen(context: ScreenContext): DeveloperBlock[] {
  const main = mainStanding(context);
  const others = currentStandings(context).filter((standing) => standing.suite !== MAIN_SUITE);
  const former = standings(context).filter((standing) => standing.suite === FORMER_SUITE);
  return [
    verdict(recallFinding(context)),
    ...(main?.latest.questions
      ? section(`${main.latest.questions.length} 道考题`, kindRows(main))
      : []),
    ...(main
      ? [
          { kind: "section" as const, title: "有没有变差" },
          ...scoreChart(main),
          { kind: "card" as const, rows: historyRows(context, main) },
        ]
      : []),
    ...section("别的考试", others.map(suiteRow)),
    ...section("以前只比字面像不像时的成绩，留作对照", former.map(suiteRow)),
  ];
}

export function suiteName(context: ScreenContext): string | null {
  const [suite, kind] = (context.target ?? "").split(KIND_JOINER);
  const known = EVAL_QUESTION_KINDS.find((entry) => entry === kind);
  if (known) return QUESTION_KINDS[known];
  return standings(context).find((standing) => standing.suite === suite)?.name ?? null;
}

export function questionKind(history: readonly EvalRound[], id: string): QuestionKind {
  const marks = history.map(
    (round) => round.questions?.find((entry) => entry.id === id)?.ok ?? null,
  );
  const earlier = marks.slice(0, -1).filter((mark): mark is boolean => mark !== null);
  if (earlier[earlier.length - 1] === true) return "new";
  if (!earlier.includes(true)) return "always";
  const lastRight = earlier.lastIndexOf(true);
  return earlier.slice(0, lastRight).includes(false) ? "flaky" : "broke";
}

export function suiteScreen(context: ScreenContext): DeveloperBlock[] {
  const [suite, asked] = (context.target ?? "").split(KIND_JOINER);
  const standing = standings(context).find((entry) => entry.suite === suite);
  if (!standing)
    return [{ kind: "card", rows: [row({ title: "找不到这套评测的成绩", titleTone: "sub" })] }];
  const { latest, previous } = standing;
  const right = (round: EvalRound | null) =>
    round?.questions?.filter((entry) => entry.ok).length ?? null;
  const difference =
    previous && latest.questions && previous.questions
      ? (right(latest) ?? 0) - (right(previous) ?? 0)
      : null;
  const sub = standing.questionsChanged
    ? "这一版题目变了，不和上一版比"
    : previous === null
      ? "还没有上一版可比"
      : difference === null
        ? standing.regressed
          ? "上一版通过，这一版没通过"
          : "和上一版一样"
        : difference < 0
          ? `比上一版少对 ${-difference} 题`
          : difference > 0
            ? `比上一版多对 ${difference} 题`
            : "和上一版一样";
  const headline: DeveloperBlock = {
    kind: "headline",
    items: [
      {
        value: score(latest),
        valueTone: standing.regressed ? "red" : "ink",
        label: latest.questions === null ? "这一版" : "这一版对的题",
        sub,
        subTone: standing.regressed ? "red" : "sub",
      },
    ],
  };
  if (latest.questions === null) return [headline];
  const blocks: DeveloperBlock[] = asked === undefined ? [headline] : [];
  const chosen = latest.questions.filter((entry) => asked === undefined || entry.kind === asked);
  const wrong = chosen
    .filter((entry) => !entry.ok)
    .map((entry) => ({ entry, kind: questionKind(standing.history, entry.id) }))
    .sort((left, right) => KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind));
  if (wrong.length) {
    const misses = (id: string) =>
      standing.history.filter(
        (round) => round.questions?.find((entry) => entry.id === id)?.ok === false,
      ).length;
    blocks.push(
      { kind: "section", title: "错的题" },
      {
        kind: "card",
        rows: wrong.map(({ entry, kind }) =>
          row({
            title: entry.title ?? "这道题没写标题",
            detail: [
              `${KIND_LABELS[kind]}${kind === "flaky" ? `（最近 ${standing.history.length} 版错 ${misses(entry.id)} 次）` : ""}`,
              ...(entry.reason && !NAMED_BY_ID.test(entry.reason) ? [entry.reason] : []),
            ].join("\n"),
            detailTone: kind === "new" ? "red" : "sub",
          }),
        ),
      },
    );
  }
  const rest = chosen.filter((entry) => entry.ok);
  if (rest.length) {
    const steady = rest.filter((entry) =>
      standing.history.every(
        (round) => round.questions?.find((one) => one.id === entry.id)?.ok !== false,
      ),
    );
    blocks.push({
      kind: "card",
      rows: [
        row({
          title: wrong.length ? `其余 ${rest.length} 题` : `${rest.length} 题`,
          value:
            steady.length === rest.length
              ? `最近 ${standing.history.length} 版都对`
              : `这一版都对，其中 ${rest.length - steady.length} 题以前错过`,
          valueTone: "sub",
        }),
      ],
    });
  }
  return blocks;
}
