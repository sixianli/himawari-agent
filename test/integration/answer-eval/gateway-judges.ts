import type { JudgeQuestion, ReasoningVerdict } from "./judge.ts";

export function reasoningPrompt(item: JudgeQuestion): string {
  return [
    "你是评测裁判。只根据下面的材料判断回答是否满足要求，不要补充材料里没有的信息。",
    `要求：${item.rule.question}`,
    `材料：\n${item.evidence}`,
    `回答：\n${item.answer}`,
    '只输出一个 JSON 对象：{"passed": true 或 false, "quote": "回答里支撑判断的原句，逐字摘抄", "reason": "一句话理由"}',
  ].join("\n\n");
}

function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, at + 1);
    }
  }
  return null;
}

export function parseReasoningVerdict(text: string): ReasoningVerdict {
  const object = firstJsonObject(text);
  if (object === null) throw new Error("REASONING_JUDGE_NOT_JSON");
  const value = JSON.parse(object) as Record<string, unknown>;
  if (typeof value["passed"] !== "boolean") throw new Error("REASONING_JUDGE_NOT_JSON");
  return {
    passed: value["passed"],
    quote: typeof value["quote"] === "string" ? value["quote"] : "",
    reason: typeof value["reason"] === "string" ? value["reason"] : "",
  };
}
