import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import type { ScreenContext } from "./context.js";
import type { EvalQuestion, EvalRound } from "./eval-rounds.js";
import { row } from "./format.js";

export const FEATURE_LABELS: Readonly<Record<string, string>> = {
  conversation: "对话",
  memory: "记忆",
  proactive: "主动",
  apps: "接应用",
  onboarding: "新用户起步",
};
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
  readonly features: readonly string[];
  readonly latest: EvalRound;
  readonly previous: EvalRound | null;
  readonly questionsChanged: boolean;
  readonly history: readonly EvalRound[];
  readonly newlyWrong: readonly EvalQuestion[];
  readonly regressed: boolean;
}

function roundsBySuite(rounds: readonly EvalRound[]): Map<string, EvalRound[]> {
  const bySuite = new Map<string, EvalRound[]>();
  for (const round of rounds)
    bySuite.set(round.suite, [...(bySuite.get(round.suite) ?? []), round]);
  return bySuite;
}

function standingOf(suite: string, rounds: readonly EvalRound[]): SuiteStanding | null {
  const latest = rounds[rounds.length - 1];
  if (!latest) return null;
  const earlier = rounds.slice(0, -1).filter((round) => round.commit !== latest.commit);
  const previousAny = earlier[earlier.length - 1] ?? null;
  const comparable = earlier.filter((round) => round.questionsSha256 === latest.questionsSha256);
  const previous =
    previousAny && previousAny.questionsSha256 === latest.questionsSha256 ? previousAny : null;
  const before = new Map((previous?.questions ?? []).map((entry) => [entry.id, entry.ok]));
  const newlyWrong = (latest.questions ?? []).filter(
    (entry) => !entry.ok && before.get(entry.id) === true,
  );
  const regressed =
    previous !== null &&
    (newlyWrong.length > 0 || (latest.questions === null && previous.passed && !latest.passed));
  const name = [...rounds].reverse().find((round) => round.title !== null)?.title ?? suite;
  return {
    suite,
    name,
    features: latest.features,
    latest,
    previous,
    questionsChanged: previousAny !== null && previous === null,
    history: [...comparable.slice(-(HISTORY_ROUNDS - 1)), latest],
    newlyWrong,
    regressed,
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
    .map(([suite, rounds]) => {
      const index = rounds.findLastIndex((round) => round.commit === commit);
      return index < 0 ? null : standingOf(suite, rounds.slice(0, index + 1));
    })
    .filter((standing): standing is SuiteStanding => standing !== null);
}

export function score(round: EvalRound): string {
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

function versionOf(context: ScreenContext, commit: string): string {
  return (
    context.history.commits.find((entry) => entry.sha === commit)?.version ?? commit.slice(0, 7)
  );
}

export function evalsScreen(context: ScreenContext): DeveloperBlock[] {
  const all = standings(context);
  if (!all.length)
    return [{ kind: "card", rows: [row({ title: "还没有评测成绩", titleTone: "sub" })] }];
  const bad = all.filter((standing) => standing.regressed);
  const compared = all.filter((standing) => standing.previous !== null);
  const newest = [...compared].sort((left, right) =>
    left.latest.recordedAt.localeCompare(right.latest.recordedAt),
  )[compared.length - 1];
  const previous = newest?.previous ?? null;
  const blocks: DeveloperBlock[] = [
    {
      kind: "headline",
      items: [
        {
          value: String(bad.length),
          valueTone: bad.length ? "red" : "ink",
          label: "套比上一版退步",
          sub:
            newest && previous
              ? `${versionOf(context, newest.latest.commit)} 对比 ${versionOf(context, previous.commit)}`
              : null,
          subTone: "sub",
        },
      ],
    },
  ];
  const wrong = bad.flatMap((standing) =>
    standing.newlyWrong.map((entry) =>
      row({
        title: entry.title ?? entry.id,
        detail: [standing.name, ...(entry.reason ? [entry.reason] : [])].join(" · "),
        open: { screen: "suite", target: standing.suite },
      }),
    ),
  );
  const failedWhole = bad
    .filter((standing) => standing.latest.questions === null)
    .map((standing) =>
      row({
        title: standing.name,
        detail: "上一版通过，这一版没通过",
        open: { screen: "suite", target: standing.suite },
      }),
    );
  if (wrong.length || failedWhole.length)
    blocks.push(
      { kind: "section", title: "这一版新错的题" },
      { kind: "card", rows: [...wrong, ...failedWhole] },
    );
  for (const [feature, label] of Object.entries(FEATURE_LABELS)) {
    const list = all.filter((standing) => standing.features[0] === feature);
    if (list.length)
      blocks.push({ kind: "section", title: label }, { kind: "card", rows: list.map(suiteRow) });
  }
  const other = all.filter(
    (standing) => standing.features[0] === undefined || !(standing.features[0] in FEATURE_LABELS),
  );
  if (other.length)
    blocks.push({ kind: "section", title: "其他" }, { kind: "card", rows: other.map(suiteRow) });
  return blocks;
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
  const standing = standings(context).find((entry) => entry.suite === context.target);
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
  const blocks: DeveloperBlock[] = [
    {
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
    },
  ];
  if (latest.questions === null) return blocks;
  const wrong = latest.questions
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
            title: entry.title ?? entry.id,
            detail: [
              `${KIND_LABELS[kind]}${kind === "flaky" ? `（最近 ${standing.history.length} 版错 ${misses(entry.id)} 次）` : ""}`,
              ...(entry.reason ? [`错成：${entry.reason}`] : []),
            ].join(" · "),
            detailTone: kind === "new" ? "red" : "sub",
          }),
        ),
      },
    );
  }
  const rest = latest.questions.filter((entry) => entry.ok);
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

export function featureSuites(context: ScreenContext, feature: string): SuiteStanding[] {
  return standings(context).filter((standing) => standing.features.includes(feature));
}

export function featureSuiteRows(context: ScreenContext, feature: string): DeveloperRow[] {
  const list = featureSuites(context, feature);
  return list.length ? list.map(suiteRow) : [row({ title: "还没有评测成绩", titleTone: "sub" })];
}
