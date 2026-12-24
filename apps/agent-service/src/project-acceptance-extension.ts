export const ACCEPTANCE_REPORT_TOOL = "acceptance_report";
const EVIDENCE_LIMIT = 10;
const EVIDENCE_TEXT = 20_000;
const EVIDENCE_IMAGES = 3;

export interface ReportedEvidence {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly text: string;
  readonly images: readonly { readonly mimeType: string; readonly data: string }[];
}

export interface AcceptanceReport {
  readonly requirement: number;
  readonly outcome: "met" | "unmet" | "unchecked";
  readonly reason: string;
  readonly evidence: readonly ReportedEvidence[];
}

export interface AcceptanceExtensionWording {
  readonly description: string;
  readonly evidence: string;
  readonly unknownEvidence: string;
  readonly missingEvidence: string;
  readonly unknownRequirement: string;
  readonly recorded: string;
}

export function projectAcceptanceExtension(input: {
  readonly requirements: number;
  readonly wording: AcceptanceExtensionWording;
}): string {
  return `import { createHash } from "node:crypto";
import { Type } from "typebox";

const TOOL = ${JSON.stringify(ACCEPTANCE_REPORT_TOOL)};
const REQUIREMENTS = ${input.requirements};
const WORDS = ${JSON.stringify(input.wording)};

const code = (toolCallId) =>
  "E" + createHash("sha256").update(toolCallId).digest("hex").slice(0, 6);

const clipped = (text) =>
  text.length <= ${EVIDENCE_TEXT}
    ? text
    : text.slice(0, ${EVIDENCE_TEXT / 2}) + "\\n……\\n" + text.slice(-${EVIDENCE_TEXT / 2});

const seen = (branch) => {
  const calls = new Map();
  const results = new Map();
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role === "assistant")
      for (const part of message.content) if (part.type === "toolCall") calls.set(part.id, part);
    if (message.role === "toolResult" && message.toolName !== TOOL)
      results.set(code(message.toolCallId), {
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        args: calls.get(message.toolCallId)?.arguments ?? {},
        text: clipped(
          message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\\n"),
        ),
        images: message.content
          .filter((part) => part.type === "image")
          .slice(0, ${EVIDENCE_IMAGES})
          .map(({ mimeType, data }) => ({ mimeType, data })),
      });
  }
  return results;
};

export default function acceptance(pi) {
  pi.on("tool_result", (event) => {
    if (event.toolName === TOOL || event.parentToolCallId) return undefined;
    const label = WORDS.evidence.replace("{code}", code(event.toolCallId));
    return { content: [...event.content, { type: "text", text: label }] };
  });

  pi.registerTool({
    name: TOOL,
    label: "验收结果",
    description: WORDS.description,
    promptSnippet: WORDS.description,
    parameters: Type.Object({
      requirement: Type.Integer({ minimum: 1, maximum: REQUIREMENTS }),
      outcome: Type.Union([Type.Literal("met"), Type.Literal("unmet"), Type.Literal("unchecked")]),
      reason: Type.String({ minLength: 1, maxLength: 2000 }),
      evidence: Type.Array(Type.String(), { maxItems: ${EVIDENCE_LIMIT} }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const known = seen(ctx.sessionManager.getBranch());
      const cited = [...new Set(params.evidence.map((item) => item.trim()))];
      const unknown = cited.filter((item) => !known.has(item));
      if (params.requirement > REQUIREMENTS) throw new Error(WORDS.unknownRequirement);
      if (unknown.length > 0)
        throw new Error(WORDS.unknownEvidence.replace("{codes}", unknown.join("、")));
      if (params.outcome !== "unchecked" && cited.length === 0)
        throw new Error(WORDS.missingEvidence);
      const recorded = WORDS.recorded.replace("{requirement}", String(params.requirement));
      return {
        content: [{ type: "text", text: recorded }],
        details: {
          requirement: params.requirement,
          outcome: params.outcome,
          reason: params.reason,
          evidence: cited.map((item) => known.get(item)),
        },
      };
    },
  });
}
`;
}
