import type {
  AcceptanceOutcome,
  AcceptanceSubject,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  TraceEvent,
  TraceStorePort,
} from "@himawari-agent/application";
import {
  type PromptEntry,
  TOOL_ACCEPTANCE_REPORT,
  TOOL_RESULT_ACCEPTANCE_INVALID,
  TOOL_RESULT_ACCEPTANCE_QUOTE,
  TOOL_RESULT_ACCEPTANCE_REPORTED,
  TOOL_RESULT_TRIAL_WORK_GONE,
  TOOL_TRIAL_WORK,
  TRIAL_CHECK_WORK,
} from "@himawari-agent/prompt-catalog";
import {
  type AcceptanceEvidence,
  type AcceptanceOutcomes,
  type AcceptanceRequirement,
  acceptanceBrief,
  type ProductionAcceptance,
} from "./production-acceptance.js";
import type { ProductionTrials, TrialReport } from "./production-trials.js";

export const TRIAL_CHECK_KIND = "trial_check";
export const TRIAL_WORK_TOOL = "trial_work";
export const TRIAL_WORK_CAPABILITY_REF = "trial.work.open";
export const ACCEPTANCE_REPORT_TOOL = "acceptance_report";
export const ACCEPTANCE_REPORT_CAPABILITY_REF = "trial.acceptance.report";

const OUTCOMES = ["met", "unmet", "unchecked"] as const satisfies readonly AcceptanceOutcome[];
const REASON_LIMIT = 2000;
const QUOTE_LIMIT = 2000;
const QUOTES_LIMIT = 10;
const SHOWN_QUOTE = 80;
const EVIDENCE_CHARACTERS = 20_000;
const EVIDENCE_IMAGES = 3;
const TRACE_PAGE = 1000;
const REMEMBERED_RUNS = 200;

const NOTES = {
  TRIAL_WORK_GONE: TOOL_RESULT_TRIAL_WORK_GONE,
  ACCEPTANCE_INPUT_INVALID: TOOL_RESULT_ACCEPTANCE_INVALID,
  ACCEPTANCE_QUOTE_NOT_FOUND: TOOL_RESULT_ACCEPTANCE_QUOTE,
} satisfies Record<string, Pick<PromptEntry, "id"> & { readonly text: string }>;

export class TrialCheckError extends Error {
  readonly code: keyof typeof NOTES;
  readonly note: string;
  constructor(code: TrialCheckError["code"], quotes: readonly string[] = []) {
    super(code);
    this.name = "TrialCheckError";
    this.code = code;
    this.note = [NOTES[code].text, ...quotes.map((quote) => quote.slice(0, SHOWN_QUOTE))].join(
      "\n",
    );
  }
}

export interface StartTrialCheckInput {
  readonly made: string;
  readonly subjectKind: AcceptanceSubject["kind"];
  readonly title: string;
  readonly goal: string;
  readonly requirements: readonly AcceptanceRequirement[];
  readonly budgetMicros: number;
  readonly hiddenSkill?: string;
}

export interface TrialCheckResult {
  readonly outcomes: AcceptanceOutcomes;
  readonly spentMicros: number;
}

export interface ProductionTrialChecksOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly trials: Pick<
    ProductionTrials,
    "start" | "read" | "listBySubject" | "of" | "fileContent"
  >;
  readonly acceptance: Pick<
    ProductionAcceptance,
    "begin" | "addRun" | "report" | "finish" | "outcomes"
  >;
  readonly traces: Pick<TraceStorePort, "readRun">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}

interface SeenResult {
  readonly toolCallId: string;
  readonly tool: string;
  readonly text: string;
  readonly images: readonly { readonly mimeType: string; readonly data: string }[];
}

type Fields = Readonly<Record<string, unknown>>;

const checkIdOf = (made: string) => `check:${made}`;
const squeezed = (text: string) => text.replace(/\s+/gu, " ").trim();
const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};

function stringsIn(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];
}

function readings(text: string): readonly string[] {
  try {
    return [text, ...stringsIn(JSON.parse(text))].map(squeezed);
  } catch {
    return [squeezed(text)];
  }
}

function clipped(text: string): string {
  if (text.length <= EVIDENCE_CHARACTERS) return text;
  const half = EVIDENCE_CHARACTERS / 2;
  return `${text.slice(0, half)}\n……\n${text.slice(-half)}`;
}

function evidenceKind(result: SeenResult): AcceptanceEvidence["kind"] {
  if (result.images.length > 0) return "screenshot";
  if (result.tool === "bash") return "command_output";
  return result.tool === "read" ? "file" : "text";
}

export function trialCheckDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: TRIAL_WORK_TOOL,
      capabilityRef: TRIAL_WORK_CAPABILITY_REF,
      alwaysResident: true,
      description: TOOL_TRIAL_WORK.text,
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: ACCEPTANCE_REPORT_TOOL,
      capabilityRef: ACCEPTANCE_REPORT_CAPABILITY_REF,
      alwaysResident: true,
      description: TOOL_ACCEPTANCE_REPORT.text,
      parameters: {
        type: "object",
        properties: {
          requirement: { type: "integer", minimum: 1 },
          outcome: { type: "string", enum: [...OUTCOMES] },
          reason: { type: "string", minLength: 1, maxLength: REASON_LIMIT },
          evidence: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: QUOTE_LIMIT },
            maxItems: QUOTES_LIMIT,
          },
        },
        required: ["requirement", "outcome", "reason", "evidence"],
        additionalProperties: false,
      },
    },
  ];
}

export class ProductionTrialChecks {
  readonly #options: ProductionTrialChecksOptions;
  readonly #made = new Map<string, string>();

  constructor(options: ProductionTrialChecksOptions) {
    this.#options = options;
  }

  async start(input: StartTrialCheckInput): Promise<string> {
    const { trials, acceptance } = this.#options;
    const made = await trials.read(input.made);
    const makerRunId = made?.runIds.at(-1);
    if (!made?.settledAt || makerRunId === undefined) throw new Error("TRIAL_CHECK_NOTHING_MADE");
    await acceptance.begin({
      id: checkIdOf(input.made),
      subject: { kind: input.subjectKind, id: input.made },
      version: null,
      makerRunId,
      requirements: input.requirements,
    });
    return trials.start({
      key: input.made,
      kind: TRIAL_CHECK_KIND,
      subject: { ref: input.made, version: "1" },
      title: input.title,
      brief: {
        text: acceptanceBrief({
          goal: input.goal,
          requirements: input.requirements,
          made: [{ title: "怎么打开", text: TRIAL_CHECK_WORK.text }],
        }),
      },
      budgetMicros: input.budgetMicros,
      files: await this.#files(made),
      ...(input.hiddenSkill === undefined
        ? {}
        : { skill: { name: input.hiddenSkill, files: null } }),
    });
  }

  async of(made: string): Promise<TrialReport | undefined> {
    return (await this.#options.trials.listBySubject(TRIAL_CHECK_KIND, made)).at(-1);
  }

  async finish(made: string): Promise<TrialCheckResult | undefined> {
    const checking = await this.of(made);
    if (!checking?.settledAt) return undefined;
    return {
      outcomes: await this.#options.acceptance.finish(checkIdOf(made), null),
      spentMicros: checking.spentMicros,
    };
  }

  async descriptors(runId: string): Promise<readonly RuntimeToolDescriptor[]> {
    return (await this.#checking(runId)) === undefined ? [] : trialCheckDescriptors();
  }

  async run(invocation: RuntimeToolInvocation): Promise<unknown> {
    const made = await this.#checking(invocation.runId);
    if (made === undefined) throw new TrialCheckError("TRIAL_WORK_GONE");
    if (invocation.capabilityRef === TRIAL_WORK_CAPABILITY_REF) return this.#open(made);
    if (invocation.capabilityRef === ACCEPTANCE_REPORT_CAPABILITY_REF)
      return this.#report(invocation, made);
    throw new TrialCheckError("ACCEPTANCE_INPUT_INVALID");
  }

  async #checking(runId: string): Promise<string | undefined> {
    const known = this.#made.get(runId);
    if (known !== undefined) return known;
    const run = await this.#options.trials.of(runId);
    if (!run) return undefined;
    const trial = await this.#options.trials.read(run.threadId);
    if (trial?.kind !== TRIAL_CHECK_KIND) return undefined;
    this.#made.set(runId, trial.subject.ref);
    if (this.#made.size > REMEMBERED_RUNS)
      this.#made.delete(this.#made.keys().next().value as string);
    return trial.subject.ref;
  }

  async #files(made: TrialReport) {
    return Promise.all(
      made.files.map(async ({ path, kind, saved }) => {
        if (kind === "deleted") return { path, bytes: null };
        const bytes = saved ? await this.#options.trials.fileContent(made.trial, path) : undefined;
        if (!bytes) throw new Error("TRIAL_CHECK_FILE_MISSING");
        return { path, bytes };
      }),
    );
  }

  async #open(made: string): Promise<unknown> {
    const work = await this.#options.trials.read(made);
    if (!work?.settledAt) throw new TrialCheckError("TRIAL_WORK_GONE");
    return {
      returned: work.returned,
      ending: work.ending,
      planned: work.actions.map(({ tool, summary, title, preview, arguments: given }) => ({
        tool,
        what: title ?? summary,
        ...(preview === null ? { arguments: given } : { preview }),
      })),
      files: work.files.map(({ path, kind, sizeBytes }) => ({ path, change: kind, sizeBytes })),
    };
  }

  async #report(invocation: RuntimeToolInvocation, made: string): Promise<unknown> {
    const { requirement, outcome: said, reason, evidence } = invocation.arguments;
    const outcome = OUTCOMES.find((known) => known === said);
    if (
      !Number.isSafeInteger(requirement) ||
      outcome === undefined ||
      typeof reason !== "string" ||
      reason.trim() === "" ||
      !Array.isArray(evidence) ||
      evidence.length > QUOTES_LIMIT ||
      !evidence.every((quote) => typeof quote === "string" && quote.trim() !== "") ||
      (outcome !== "unchecked" && evidence.length === 0)
    )
      throw new TrialCheckError("ACCEPTANCE_INPUT_INVALID");
    const { acceptance, trials } = this.#options;
    const id = checkIdOf(made);
    const run = await trials.of(invocation.runId);
    const runIds = run ? ((await trials.read(run.threadId))?.runIds ?? []) : [];
    const cited = await this.#cited(runIds, evidence as readonly string[]);
    for (const runId of new Set([...cited.keys(), invocation.runId as string])) {
      const added = await acceptance.addRun(id, runId);
      if (!added.accepted) throw new Error(added.reason);
    }
    const answer = await acceptance.report({
      id,
      runId: invocation.runId,
      number: requirement as number,
      outcome,
      reason: reason.trim(),
      evidence: [...cited.values()].flat(),
    });
    if (!answer.accepted) {
      if (answer.reason === "ACCEPTANCE_REQUIREMENT_UNKNOWN")
        throw new TrialCheckError("ACCEPTANCE_INPUT_INVALID");
      throw new Error(answer.reason);
    }
    const reported = new Set(answer.check.results.map(({ requirementId }) => requirementId));
    return {
      recorded: requirement,
      left: answer.check.requirementIds.flatMap((known, index) =>
        reported.has(known) ? [] : [index + 1],
      ),
      note: TOOL_RESULT_ACCEPTANCE_REPORTED.text,
    };
  }

  async #cited(
    runIds: readonly string[],
    quotes: readonly string[],
  ): Promise<ReadonlyMap<string, readonly AcceptanceEvidence[]>> {
    const wanted = new Set(quotes.map(squeezed));
    const cited = new Map<string, Map<string, { result: SeenResult; quotes: string[] }>>();
    for (const runId of [...runIds].reverse()) {
      if (wanted.size === 0) break;
      for (const result of (await this.#results(runId)).reverse()) {
        const texts = readings(result.text);
        for (const quote of wanted) {
          if (!texts.some((text) => text.includes(quote))) continue;
          wanted.delete(quote);
          const inRun = cited.get(runId) ?? new Map();
          const found = inRun.get(result.toolCallId) ?? { result, quotes: [] };
          found.quotes.push(quote);
          cited.set(runId, inRun.set(result.toolCallId, found));
        }
      }
    }
    if (wanted.size > 0) throw new TrialCheckError("ACCEPTANCE_QUOTE_NOT_FOUND", [...wanted]);
    return new Map(
      [...cited].map(([runId, results]) => [
        runId,
        [...results.values()].map(
          ({ result, quotes: found }): AcceptanceEvidence => ({
            kind: evidenceKind(result),
            toolCallId: result.toolCallId,
            content: {
              title: found.join("\n"),
              text: clipped(result.text),
              ...(result.images.length > 0 ? { images: result.images } : {}),
            },
          }),
        ),
      ]),
    );
  }

  async #results(runId: string): Promise<SeenResult[]> {
    const results: SeenResult[] = [];
    let after = 0;
    for (;;) {
      const events = await this.#options.traces.readRun(
        runId as TraceEvent["runId"],
        after,
        TRACE_PAGE,
      );
      for (const event of events) {
        if (event.eventType !== "runtime.message") continue;
        const envelope = await this.#json(event.payloadRef);
        if (envelope["role"] !== "toolResult" || typeof envelope["payloadRef"] !== "string")
          continue;
        const message = await this.#json(envelope["payloadRef"]);
        const { toolCallId, toolName, content } = message;
        if (typeof toolCallId !== "string" || toolName === ACCEPTANCE_REPORT_TOOL) continue;
        const parts = (Array.isArray(content) ? content : []).map(fields);
        results.push({
          toolCallId,
          tool: typeof toolName === "string" ? toolName : "",
          text: parts
            .flatMap(({ type, text }) => (type === "text" && typeof text === "string" ? text : []))
            .join("\n"),
          images: parts
            .flatMap(({ type, mimeType, data }) =>
              type === "image" && typeof mimeType === "string" && typeof data === "string"
                ? { mimeType, data }
                : [],
            )
            .slice(0, EVIDENCE_IMAGES),
        });
      }
      const last = events.at(-1);
      if (!last || events.length < TRACE_PAGE) return results;
      after = last.sequence;
    }
  }

  async #json(ref: unknown): Promise<Fields> {
    if (typeof ref !== "string") return {};
    const payload = await this.#options.payloads.get(ref as never);
    if (payload?.contentType !== "application/json") return {};
    const { ownerId, agentId } = this.#options;
    const bytes = await this.#options.protector.unprotect({ ownerId, agentId, payload });
    return fields(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  }
}
