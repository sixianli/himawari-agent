import { SKILL_TRIAL_KIND } from "../../apps/agent-service/src/production-skill-trials.ts";
import {
  ACCEPTANCE_REPORT_CAPABILITY_REF,
  TRIAL_CHECK_KIND,
  TRIAL_WORK_CAPABILITY_REF,
} from "../../apps/agent-service/src/production-trial-checks.ts";
import {
  SKILL_CHOICE_CAPABILITY_REF,
  SKILL_DESCRIPTION_CAPABILITY_REF,
} from "../../apps/agent-service/src/skill-reading-test.ts";
import { DATES, type Play, SKILL, TOTAL, type Turn } from "./skill-trial-bench.fixture.ts";

export const text = (turn: Turn) =>
  turn.skill?.map(({ bytes }) => new TextDecoder().decode(bytes)).join("\n") ?? "";
export const dated = (turn: Turn) => text(turn).includes("2026/12/22");

export async function make(turn: Turn, good: boolean) {
  turn.write("expenses.md", good ? "2026/12/01 10 元\n合计 10 元" : "12 月 1 日 10 元\n合计 10 元");
  return "表在 expenses.md";
}

export async function check(turn: Turn, made: string) {
  await turn.use(TRIAL_WORK_CAPABILITY_REF, {});
  await turn.see("read", made);
  const lines = turn.brief.split("\n");
  const numbered = (requirement: string) =>
    Number(lines.find((line) => line.endsWith(requirement))?.split(".")[0]);
  await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
    requirement: numbered(DATES),
    outcome: made.includes("2026/12/01") ? "met" : "unmet",
    reason: "看了第一行的日期",
    evidence: [made.split("\n")[0]],
  });
  await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
    requirement: numbered(TOTAL),
    outcome: "met",
    reason: "最后一行有合计",
    evidence: ["合计 10 元"],
  });
  return "验完了";
}

export async function choose(turn: Turn, reads: (saying: string) => boolean) {
  const sayings = [...turn.brief.matchAll(/^(\d+)\. (.+)$/gmu)];
  await turn.use(SKILL_CHOICE_CAPABILITY_REF, {
    choices: sayings.map(([, number, saying]) => ({
      number: Number(number),
      skill: reads(saying ?? "") ? SKILL : null,
    })),
  });
  return "选好了";
}

export const wanted = (saying: string) => saying === "帮我报销" || saying === "整理这几张发票";

export function player(options: {
  readonly good?: (turn: Turn) => boolean;
  readonly reads?: (saying: string, turn: Turn) => boolean;
  readonly seen?: Turn[];
  readonly verify?: boolean;
}): Play {
  return async (turn) => {
    options.seen?.push(turn);
    if (turn.report.kind === SKILL_TRIAL_KIND) return make(turn, (options.good ?? dated)(turn));
    if (turn.report.kind === TRIAL_CHECK_KIND && options.verify === false) return "没条件验";
    if (turn.report.kind === TRIAL_CHECK_KIND) return check(turn, turn.read("expenses.md"));
    if (turn.report.subject.version.startsWith("write:")) {
      await turn.use(SKILL_DESCRIPTION_CAPABILITY_REF, { description: "报销、整理发票时用" });
      return "写好了";
    }
    return choose(turn, (saying) => (options.reads ?? wanted)(saying, turn));
  };
}
