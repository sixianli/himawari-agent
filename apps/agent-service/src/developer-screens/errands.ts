import {
  ACTION_UNDO_CHANGED_ERROR_CODE,
  ACTION_UNDO_FAILED_ERROR_CODE,
  ACTION_UNDO_GONE_ERROR_CODE,
  ACTION_WITHDRAWN_ERROR_CODE,
} from "@himawari-agent/application";
import type { DeveloperActionFact } from "@himawari-agent/application/developer-metrics";
import type { DeveloperBlock, DeveloperRow } from "@himawari-agent/gateway-contracts";
import { type ScreenContext, within } from "./context.js";
import { DAY_MS, row, stamp } from "./format.js";
import { noneRow } from "./runs.js";
import { type Finding, type Issue, section, thisRange, verdict } from "./say.js";

const SHOWN = 60;

const FAILURES: Readonly<Record<string, string>> = {
  [ACTION_UNDO_CHANGED_ERROR_CODE]: "后来又改过",
  [ACTION_UNDO_GONE_ERROR_CODE]: "东西已经不在了",
  [ACTION_UNDO_FAILED_ERROR_CODE]: "撤回时出错",
};

const BASES: Readonly<Record<string, string>> = {
  approved: "问过你，你同意了",
  rule: "照你立的规则",
  allowance: "照你给的“都行”",
  option: "照你选的选项",
  policy: "没问你",
};

interface Errand {
  readonly name: string;
  readonly done: readonly DeveloperActionFact[];
  readonly failed: readonly DeveloperActionFact[];
  readonly asked: number;
  readonly agreed: number;
  readonly allowed: readonly DeveloperActionFact[];
  readonly undone: number;
  readonly undoFailed: readonly DeveloperActionFact[];
  readonly entries: readonly DeveloperActionFact[];
}

const UNKNOWN_RESULT = "不知道办没办成";

function failedToDo(action: DeveloperActionFact): boolean {
  return (
    (action.state === "not_done" || action.state === "unknown") &&
    action.errorCode !== ACTION_WITHDRAWN_ERROR_CODE
  );
}

function errands(context: ScreenContext): Errand[] {
  const actions = context.facts.usage.actions.filter((action) =>
    within(action.createdAt, context.actionsFrom, context.to),
  );
  const byId = new Map(actions.map((action) => [action.id, action]));
  const groups = new Map<string, DeveloperActionFact[]>();
  for (const action of actions) {
    const original = action.undoOf === null ? undefined : byId.get(action.undoOf);
    const name = context.errandName((original ?? action).capabilityRef);
    if (name !== null) groups.set(name, [...(groups.get(name) ?? []), action]);
  }
  return [...groups.entries()]
    .map(([name, entries]) => {
      const own = entries.filter((action) => action.undoOf === null);
      const undos = entries.filter((action) => action.undoOf !== null);
      const agreed = own.filter((action) => action.basis === "approved").length;
      return {
        name,
        entries,
        done: own.filter((action) => action.state === "done"),
        failed: own.filter(failedToDo),
        agreed,
        asked: agreed + own.filter((action) => action.state === "asked").length,
        allowed: own.filter((action) => action.basis !== null && action.basis !== "approved"),
        undone:
          undos.filter((action) => action.state === "done").length +
          own.filter((action) => action.errorCode === ACTION_WITHDRAWN_ERROR_CODE).length,
        undoFailed: undos.filter(failedToDo),
      };
    })
    .sort(
      (left, right) =>
        right.done.length - left.done.length || left.name.localeCompare(right.name, "zh"),
    );
}

function repeated(context: ScreenContext, failures: readonly DeveloperActionFact[]): boolean {
  const { repeatedFailures, repeatedFailureDays } = context.judgement;
  const times = failures
    .map((action) => Date.parse(action.createdAt))
    .sort((left, right) => left - right);
  return times.some((at, index) => {
    const nth = times[index + repeatedFailures - 1];
    return nth !== undefined && nth - at <= repeatedFailureDays * DAY_MS;
  });
}

function why(action: DeveloperActionFact): string | null {
  return FAILURES[action.errorCode ?? ""] ?? null;
}

function failureCounts(list: readonly Errand[]): (readonly [name: string, count: number])[] {
  const failed = list.flatMap((errand) => errand.failed);
  const unknown = failed.filter((action) => action.state === "unknown").length;
  const undoFailed = list.reduce((sum, errand) => sum + errand.undoFailed.length, 0);
  const counts = [
    ["没办成", failed.length - unknown],
    [UNKNOWN_RESULT, unknown],
    ["撤回没撤成", undoFailed],
  ] as const;
  return counts.filter(([, count]) => count > 0);
}

function failureText(list: readonly Errand[]): string {
  return failureCounts(list)
    .map(([name, count]) => `${name} ${count} 次`)
    .join("，");
}

function lastFailure(context: ScreenContext, errand: Errand): string | null {
  const last = [...errand.failed, ...errand.undoFailed]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .at(-1);
  if (!last) return null;
  const reason = why(last);
  return [stamp(Date.parse(last.createdAt), context.timeZone), ...(reason ? [reason] : [])].join(
    " · ",
  );
}

function repeatedErrands(context: ScreenContext): Errand[] {
  return errands(context).filter((errand) =>
    repeated(context, [...errand.failed, ...errand.undoFailed]),
  );
}

export function errandIssues(context: ScreenContext): Issue[] {
  return [
    ...context.facts.usage.reconnects.map((connection) => ({
      level: "bad" as const,
      title: `${connection.name} 要重新授权`,
      value: "断了",
      detail: `${stamp(Date.parse(connection.since), context.timeZone)} 起`,
      open: { screen: "errands", target: null } as const,
    })),
    ...repeatedErrands(context).map((errand) => ({
      level: "bad" as const,
      title: `${errand.name}${failureCounts([errand])
        .map(([name]) => name)
        .join("、")}`,
      value: `${errand.failed.length + errand.undoFailed.length} 次`,
      detail: lastFailure(context, errand),
      open: { screen: "errand", target: errand.name } as const,
    })),
  ];
}

export function errandsDone(context: ScreenContext): number {
  return errands(context).reduce((sum, errand) => sum + errand.done.length, 0);
}

function lastErrandAt(context: ScreenContext): number | null {
  const last = context.facts.usage.lastActions.find(
    (action) => context.errandName(action.capabilityRef) !== null,
  );
  return last ? Date.parse(last.at) : null;
}

export function errandsFinding(context: ScreenContext): Finding {
  const issues = errandIssues(context);
  const list = errands(context);
  const done = list.reduce((sum, errand) => sum + errand.done.length, 0);
  const asked = list.reduce((sum, errand) => sum + errand.asked, 0);
  const agreed = list.reduce((sum, errand) => sum + errand.agreed, 0);
  const failures = failureText(list);
  const facts = [
    `${thisRange(context)}办成 ${done} 件`,
    asked === 0
      ? "没有一件要当面问你"
      : `问过你 ${asked} 次，${asked === agreed ? "你都同意了" : `你同意 ${agreed} 次`}`,
  ].join("，");
  const [broken] = context.facts.usage.reconnects;
  const [worst] = repeatedErrands(context);
  if (broken)
    return { judgement: "bad", title: `${broken.name} 要重新授权`, detail: facts, issues };
  if (worst)
    return {
      judgement: "bad",
      title: `${worst.name}：${failureText([worst])}`,
      detail: facts,
      issues,
    };
  if (failures)
    return {
      judgement: "unsure",
      title: `${failures}，还看不出是不是老毛病`,
      detail: `${facts}。同一类事 ${context.judgement.repeatedFailureDays} 天里满 ${context.judgement.repeatedFailures} 次才算`,
      issues,
    };
  if (list.length) return { judgement: "good", title: facts, detail: "没有哪一类老办不成", issues };
  const last = lastErrandAt(context);
  if (last === null)
    return { judgement: "unsure", title: "还看不出来：还没替你办过事", detail: null, issues };
  return {
    judgement: "good",
    title: `${thisRange(context)}没替你动过东西，这是正常的`,
    detail: `接着的应用都连着。上一次是 ${stamp(last, context.timeZone)}`,
    issues,
  };
}

function askedText(errand: Errand): string {
  const allowed = [...new Set(errand.allowed.map((action) => action.basis as string))].map(
    (basis) => {
      const count = errand.allowed.filter((action) => action.basis === basis).length;
      return basis === "policy"
        ? errand.asked
          ? `${count} 次没问你`
          : "没问你"
        : `${count} 次${BASES[basis] ?? basis}`;
    },
  );
  return [
    ...(errand.asked
      ? [
          `问你 ${errand.asked} 次${
            errand.asked === errand.agreed ? "都同意" : `，同意 ${errand.agreed} 次`
          }`,
        ]
      : []),
    ...allowed,
    ...(errand.undone ? [`撤回 ${errand.undone} 次`] : []),
  ].join("，");
}

export function errandsScreen(context: ScreenContext): DeveloperBlock[] {
  const list = errands(context);
  const most = Math.max(1, ...list.map((errand) => errand.done.length));
  const troubled = list.filter((errand) => errand.failed.length + errand.undoFailed.length > 0);
  const { reconnects } = context.facts.usage;
  return [
    verdict(errandsFinding(context)),
    ...section(
      "哪类事，办成几件",
      list.map((errand) =>
        row({
          title: errand.name,
          value: String(errand.done.length),
          detail: askedText(errand) || null,
          bar: { share: errand.done.length / most, swatch: "first" },
          open: { screen: "errand", target: errand.name },
        }),
      ),
    ),
    ...section(
      troubled.some((errand) => errand.failed.some((action) => action.state === "unknown"))
        ? `没办成，或${UNKNOWN_RESULT}`
        : "没办成",
      troubled.map((errand) =>
        row({
          title: errand.name,
          value: `${errand.failed.length + errand.undoFailed.length} 次`,
          valueTone: repeated(context, [...errand.failed, ...errand.undoFailed]) ? "red" : "ink",
          detail: failureText([errand]),
          open: { screen: "errand", target: errand.name },
        }),
      ),
    ),
    ...section(
      "接着的应用",
      reconnects.length
        ? reconnects.map((connection) =>
            row({
              title: connection.name,
              value: "要重新授权",
              valueTone: "red",
              detail: `${stamp(Date.parse(connection.since), context.timeZone)} 起`,
            }),
          )
        : [row({ title: "没有要重新授权的", titleTone: "sub" })],
    ),
  ];
}

function entryRow(context: ScreenContext, action: DeveloperActionFact): DeveloperRow {
  const failed = failedToDo(action);
  const undo = action.undoOf !== null;
  const reason = why(action);
  const state = failed
    ? action.state === "unknown"
      ? UNKNOWN_RESULT
      : undo
        ? "没撤成"
        : "没办成"
    : action.errorCode === ACTION_WITHDRAWN_ERROR_CODE
      ? "你撤回了"
      : action.state === "done"
        ? undo
          ? "撤回了"
          : "办成了"
        : action.state === "asked"
          ? "问了你，没同意或还没答"
          : "正在办";
  return row({
    title: `${undo ? "撤回：" : ""}${action.title ?? action.detail}`,
    detail: [
      stamp(Date.parse(action.createdAt), context.timeZone),
      state,
      ...(failed && reason ? [reason] : []),
      ...(!undo && action.basis !== null ? [BASES[action.basis] ?? action.basis] : []),
    ].join(" · "),
    detailTone: failed ? "red" : "sub",
    open: { screen: "run", target: action.runId },
  });
}

export function errandScreen(context: ScreenContext): DeveloperBlock[] {
  const errand = errands(context).find((entry) => entry.name === context.target);
  const entries = [...(errand?.entries ?? [])].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  );
  return [
    {
      kind: "card",
      rows: entries.length
        ? entries.slice(0, SHOWN).map((action) => entryRow(context, action))
        : [noneRow()],
    },
  ];
}
