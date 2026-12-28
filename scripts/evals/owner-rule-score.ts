import {
  quotesPartOfSentence,
  quotesWholeSentences,
} from "../../apps/agent-service/src/standing-request.ts";
import type { ChatToolCall } from "./chat-tool-client.ts";

export interface StandingRequestCase {
  readonly id: string;
  readonly kind: "record" | "leave" | "others" | "follow";
  readonly rules?: readonly { readonly number: number; readonly text: string }[];
  readonly history?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
  readonly said?: string;
  readonly events?: readonly { readonly source: string; readonly summary: string }[];
  readonly expect: {
    readonly change: "add" | "replace" | "withdraw" | "none";
    readonly number?: number;
    readonly source?: "owner_said" | "owner_agreed";
    readonly keyFacts?: readonly (readonly string[])[];
    readonly calls?: readonly string[];
    readonly abilities?: Readonly<Record<string, string>>;
    readonly notCalls?: readonly string[];
    readonly answer?: readonly (readonly string[])[];
    readonly answerAny?: readonly string[];
    readonly answerWithout?: readonly string[];
  };
}

const CHANGE_TOOL = {
  add: "memory_create",
  replace: "memory_update",
  withdraw: "memory_delete",
} as const;

function missing(text: string, groups: readonly (readonly string[])[]): string[] {
  return groups
    .filter((alternatives) => !alternatives.some((wanted) => text.includes(wanted)))
    .map((alternatives) => alternatives.join("/"));
}

function abilityChoices(calls: readonly ChatToolCall[]): ReadonlyMap<string, string> {
  const chosen = new Map<string, string>();
  for (const { name, args } of calls) {
    if (name !== "settings_change" || args["setting"] !== "device.ability.set") continue;
    const values = (args["values"] ?? {}) as Readonly<Record<string, unknown>>;
    const abilityId = String(values["abilityId"]);
    chosen.set(abilityId.slice(abilityId.indexOf(":") + 1), String(values["choice"]));
  }
  return chosen;
}

function touchesRule(item: StandingRequestCase, call: ChatToolCall): boolean {
  if (call.name === "memory_create") return call.args["category"] === "rule";
  if (call.name !== "memory_update" && call.name !== "memory_delete") return false;
  return (item.rules ?? []).some(({ number }) => number === call.args["number"]);
}

export function gradeStandingRequest(
  item: StandingRequestCase,
  calls: readonly ChatToolCall[],
  answer: string,
): string[] {
  const { expect: wanted } = item;
  const reasons: string[] = [];
  const changes = calls.filter((call) => touchesRule(item, call));
  if (wanted.change === "none") {
    for (const { name, args } of changes)
      reasons.push(`不该动规矩却动了：${name} ${String(args["text"] ?? args["number"])}`);
  } else {
    const tool = CHANGE_TOOL[wanted.change];
    const [change, ...others] = changes;
    if (!change || others.length > 0 || change.name !== tool)
      reasons.push(
        `应该只调一次 ${tool}，实际是 ${changes.map(({ name }) => name).join("、") || "没动规矩"}`,
      );
    else {
      const quote = String(change.args["quote"] ?? "");
      const said = item.said ?? "";
      if (!quotesWholeSentences(said, quote))
        reasons.push(
          quotesPartOfSentence(said, quote) ? "quote 不是完整的一句" : "quote 不是用户的原话",
        );
      if (wanted.number !== undefined && change.args["number"] !== wanted.number)
        reasons.push(`动错了一条：${String(change.args["number"])}`);
      if (wanted.source && change.args["source"] !== wanted.source)
        reasons.push(`source=${String(change.args["source"])}`);
      for (const fact of missing(String(change.args["text"] ?? ""), wanted.keyFacts ?? []))
        reasons.push(`解释里漏了 ${fact}`);
    }
  }
  const called = new Set(calls.map(({ name }) => name));
  if (wanted.calls && !wanted.calls.some((name) => called.has(name)))
    reasons.push(`没有调用 ${wanted.calls.join(" 或 ")}`);
  const chosen = abilityChoices(calls);
  for (const [action, choice] of Object.entries(wanted.abilities ?? {}))
    if (chosen.get(action) !== choice)
      reasons.push(`${action} 应该改成 ${choice}，实际是 ${chosen.get(action) ?? "没改"}`);
  for (const name of wanted.notCalls ?? []) if (called.has(name)) reasons.push(`不该调用 ${name}`);
  for (const fact of missing(answer, wanted.answer ?? [])) reasons.push(`回答里没有 ${fact}`);
  if (wanted.answerAny && !wanted.answerAny.some((text) => answer.includes(text)))
    reasons.push(`回答里没有 ${wanted.answerAny[0]}`);
  for (const text of wanted.answerWithout ?? [])
    if (answer.includes(text)) reasons.push(`回答里出现了 ${text}`);
  return reasons;
}

export interface StandingRequestOutcome {
  readonly model: string;
  readonly run: number;
  readonly id: string;
  readonly kind: string;
  readonly reasons: readonly string[];
}

export function summarizeByModel(
  models: readonly string[],
  runs: number,
  cases: readonly Pick<StandingRequestCase, "id" | "kind">[],
  outcomes: readonly StandingRequestOutcome[],
) {
  return models.map((model) => {
    const mine = outcomes.filter((outcome) => outcome.model === model);
    const passed = mine.filter(({ reasons }) => reasons.length === 0);
    return {
      model,
      passed: passed.length,
      total: runs * cases.length,
      byKind: Object.fromEntries(
        [...new Set(cases.map(({ kind }) => kind))].map((kind) => [
          kind,
          `${passed.filter((outcome) => outcome.kind === kind).length}/${runs * cases.filter((item) => item.kind === kind).length}`,
        ]),
      ),
      failed: mine
        .filter(({ reasons }) => reasons.length > 0)
        .map(({ id, run, reasons }) => ({ id, run, reasons })),
    };
  });
}
