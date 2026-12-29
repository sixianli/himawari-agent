import type {
  ModelInvocationAdmissionResolver,
  ModelUsageStorePort,
  ProjectLineRecord,
  ProjectStorePort,
} from "@himawari-agent/application";
import {
  type AgentRuntimePort,
  EGRESS_PLACEHOLDER_LEGEND_WITH_RESTORE,
  type ModelEgress,
  type RuntimeRequest,
} from "@himawari-agent/application/runtime-port";
import {
  ACCEPTANCE_REPORT_DESCRIPTION,
  ACCEPTANCE_REPORT_EVIDENCE,
  ACCEPTANCE_REPORT_MISSING_EVIDENCE,
  ACCEPTANCE_REPORT_RECORDED,
  ACCEPTANCE_REPORT_UNKNOWN_EVIDENCE,
  ACCEPTANCE_REPORT_UNKNOWN_REQUIREMENT,
  ONLINE_PI_INSTRUCTIONS,
  PROJECT_CHECK_INSTRUCTIONS,
  PROJECT_PI_INSTRUCTIONS,
  PROJECT_STEPS_DESCRIPTION,
  PROJECT_STEPS_SENT,
  PROJECT_TELL_DESCRIPTION,
  PROJECT_TELL_SENT,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import {
  answeredPricing,
  leastThinkingLevel,
  type ModelResponse,
  type PiModelBinding,
  type PiModelBindingPort,
  type RemotePiToolProgress,
  type RemotePiToolResult,
} from "@himawari-agent/runtime-pi";
import type { ProjectLine, UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import type { AcceptanceEvidence, ProductionAcceptance } from "./production-acceptance.js";
import { computerOf } from "./production-line-files.js";
import type { ProductionOnlineWork } from "./production-online-work.js";
import type { ProductionProjectFiles } from "./production-project-files.js";
import type {
  ProjectModelAdmission,
  ProjectModelEndpoint,
  ProjectModelOutcome,
  ProjectModelRelayOptions,
  ProjectModelUsage,
} from "./production-project-model-relay.js";
import { ProjectPi, type ProjectPiCheck, type ProjectPiModel } from "./production-project-pi.js";
import { projectCheckId, projectCheckPlace } from "./production-project-work.js";
import {
  ACCEPTANCE_REPORT_TOOL,
  type AcceptanceReport,
  projectAcceptanceExtension,
  type ReportedEvidence,
} from "./project-acceptance-extension.js";

import {
  PROJECT_LETTER_TOOL,
  PROJECT_STEPS_TOOL,
  type ProjectLetter,
  type ProjectStep,
  projectLetterExtension,
} from "./project-letter-extension.js";

export interface ProductionProjectsOptions {
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly store: Pick<ProjectStorePort, "readLine">;
  readonly computers: UserComputers;
  readonly models: PiModelBindingPort;
  readonly egress: ModelEgress;
  readonly acceptance: Pick<ProductionAcceptance, "addRun" | "report">;
  readonly onReportRefused?: (threadId: string, code: string) => void;
  readonly sessionOf: (line: ProjectLineRecord) => Promise<string | undefined>;
  readonly onSteps: (input: {
    readonly threadId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly steps: readonly ProjectStep[];
  }) => Promise<void>;
  readonly onLetter: (input: {
    readonly threadId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly letter: ProjectLetter;
  }) => Promise<void>;
  readonly remainingMicros: (threadId: string) => Promise<number>;
  readonly modelBackAt?: () => Promise<string | null>;
  readonly online?: Pick<ProductionOnlineWork, "enter" | "prepare" | "collect">;
  readonly files?: Pick<ProductionProjectFiles, "prepare" | "collect">;
  readonly usage?: {
    readonly store: Pick<ModelUsageStorePort, "record">;
    readonly onFailure: (error: unknown) => void;
  };
  readonly onWaiting?: (threadId: string, code: string) => void;
  readonly onModelResponse: (request: RuntimeRequest, response: ModelResponse) => void;
  readonly onRunEnded: () => void;
  readonly now: () => string;
  readonly runArrivesWithinMs?: number;
  readonly pollMs?: number;
}

interface ModelCall {
  readonly stop: AbortController;
  readonly over: Promise<void>;
  finish(): void;
}

interface WorkingLine {
  readonly request: RuntimeRequest;
  readonly binding: PiModelBinding;
  readonly payer: string;
  readonly calls: Set<ModelCall>;
  readonly doing: "making" | "checking";
  lastResponse?: ModelResponse;
  readonly commands: Map<string, ProjectCommand>;
}

export interface ProjectCommand {
  readonly id: string;
  readonly text: string;
  readonly output: string;
  readonly state: "running" | "done" | "failed";
}

const COMMAND_TOOL = "bash";
const COMMANDS_KEPT = 20;
const COMMAND_TEXT_KEPT = 4_000;
const COMMAND_OUTPUT_KEPT = 16_000;

const shownOutput = (result: unknown) =>
  (
    (result as { readonly content?: readonly { readonly text?: unknown }[] } | undefined)
      ?.content ?? []
  )
    .flatMap(({ text }) => (typeof text === "string" ? [text] : []))
    .join("\n");

const ENDPOINT_APIS: Readonly<Record<ProjectModelEndpoint, string>> = Object.freeze({
  messages: "anthropic-messages",
  "chat/completions": "openai-completions",
});
const PROJECT_PI_APIS = Object.freeze(["anthropic-messages", "openai-completions"] as const);
const RUN_ARRIVES_WITHIN_MS = 60_000;
const POLL_MS = 250;
const HANDOVER_SHARE_FOR_MODEL_CALLS = 0.5;
const SERVICE_AWAY = Object.freeze({
  allowed: false,
  httpStatus: 503,
  code: "PROJECT_LINE_NOT_RUNNING",
  message: "这条线现在没有在做的活，稍后重试",
} as const);

const OTHER_MODEL = Object.freeze({
  allowed: false,
  httpStatus: 403,
  code: "PROJECT_MODEL_NOT_ALLOWED",
  message: "这条线不能用这个模型接口",
} as const);

const computerLine = (ownerId: string, line: ProjectLineRecord): ProjectLine => ({
  ownerId,
  project: line.projectId,
  line: computerOf(line),
});

const instructionsOf = (line: ProjectLineRecord): string =>
  (line.kind === "online"
    ? ONLINE_PI_INSTRUCTIONS
    : line.checksThreadId === null
      ? PROJECT_PI_INSTRUCTIONS
      : PROJECT_CHECK_INSTRUCTIONS
  ).text;

const workRun = (request: RuntimeRequest, threadId: string) => ({
  runId: request.runId,
  threadId,
});

export const REPORT_WORDING = {
  description: ACCEPTANCE_REPORT_DESCRIPTION.text,
  evidence: renderPrompt(ACCEPTANCE_REPORT_EVIDENCE, { code: "{code}" }),
  unknownEvidence: renderPrompt(ACCEPTANCE_REPORT_UNKNOWN_EVIDENCE, { codes: "{codes}" }),
  missingEvidence: ACCEPTANCE_REPORT_MISSING_EVIDENCE.text,
  unknownRequirement: ACCEPTANCE_REPORT_UNKNOWN_REQUIREMENT.text,
  recorded: renderPrompt(ACCEPTANCE_REPORT_RECORDED, { requirement: "{requirement}" }),
};

const NO_TOOLS = "export default () => {};";
const LETTERS = projectLetterExtension({
  letters: { description: PROJECT_TELL_DESCRIPTION.text, sent: PROJECT_TELL_SENT.text },
  steps: { description: PROJECT_STEPS_DESCRIPTION.text, sent: PROJECT_STEPS_SENT.text },
});

const EVIDENCE_KINDS: Readonly<Record<string, AcceptanceEvidence["kind"]>> = {
  bash: "command_output",
  read: "file",
};

function evidenceOf(reported: ReportedEvidence): AcceptanceEvidence {
  const { toolCallId, toolName, args, text, images } = reported;
  const title = args["command"] ?? args["path"];
  return {
    kind: images.length > 0 ? "screenshot" : (EVIDENCE_KINDS[toolName] ?? "text"),
    toolCallId,
    content: {
      title: typeof title === "string" ? title : `${toolName} ${JSON.stringify(args)}`,
      text,
      ...(images.length > 0 ? { images } : {}),
    },
  };
}

const billed = (usage: ProjectModelUsage) => ({
  ...usage,
  inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
});

const lastEvent = (type: string) =>
  type === "runtime.completed" ||
  type === "runtime.failed" ||
  type === "runtime.cancelled" ||
  type === "runtime.handover_paused";

const paused = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export function projectPiModel(binding: PiModelBinding): ProjectPiModel {
  const { model } = binding;
  const api = PROJECT_PI_APIS.find((supported) => supported === model.api);
  if (!api) throw new Error("PROJECT_MODEL_API_UNSUPPORTED");
  return {
    id: model.id,
    api,
    reasoning: model.reasoning,
    input: model.input,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    cost: model.cost,
    ...(model.thinkingLevelMap
      ? {
          thinkingLevelMap: Object.fromEntries(
            Object.entries(model.thinkingLevelMap).filter(
              (entry): entry is [string, string | null] => entry[1] !== undefined,
            ),
          ),
        }
      : {}),
    ...(model.compat ? { compat: { ...model.compat } } : {}),
  };
}

export class ProductionProjects {
  readonly #options: ProductionProjectsOptions;
  readonly #working = new Map<string, WorkingLine>();
  #calls = 0;
  #handingOver = false;

  constructor(options: ProductionProjectsOptions) {
    this.#options = options;
  }

  runEnded(): void {
    this.#options.onRunEnded();
  }

  lineOf(threadId: string | null): Promise<ProjectLineRecord | undefined> {
    const { ownerId, agentId, store } = this.#options;
    return threadId === null
      ? Promise.resolve(undefined)
      : store.readLine({ ownerId, agentId, threadId });
  }

  doing(lineThreadId: string): WorkingLine["doing"] | undefined {
    return this.#working.get(lineThreadId)?.doing;
  }

  async remote(request: RuntimeRequest): Promise<ProjectPi> {
    const line = await this.lineOf(request.threadId);
    if (!line) throw new Error("PROJECT_LINE_MISSING");
    const binding = await this.#options.models.resolve(request.modelRef);
    const check = line.checksThreadId === null ? undefined : await this.#checkOf(line, request);
    const session = check ? undefined : await this.#options.sessionOf(line);
    const { onWaiting } = this.#options;
    let waitingFor: string | undefined;
    await this.#computerFree(computerOf(line), request);
    if (line.kind === "online") await this.#online().prepare(workRun(request, line.threadId));
    else await this.#options.files?.prepare(line);
    this.#working.set(computerOf(line), {
      request,
      binding,
      payer: line.threadId,
      calls: new Set(),
      doing: check ? "checking" : "making",
      commands: new Map(),
    });
    return new ProjectPi(
      {
        computers: this.#options.computers,
        now: () => Date.parse(this.#options.now()),
        ...(onWaiting
          ? {
              onWaiting: (_line, code) => {
                if (code !== waitingFor) onWaiting(line.threadId, code);
                waitingFor = code;
              },
            }
          : {}),
      },
      computerLine(request.ownerId, line),
      {
        ...(check ? { check: check.at } : {}),
        ...(session === undefined ? {} : { session }),
        extension: check?.extension ?? (line.kind === "online" ? NO_TOOLS : LETTERS),
        model: projectPiModel(binding),
        thinkingLevel: request.thinkingLevel ?? leastThinkingLevel(binding.model),
        instructions: `${instructionsOf(line)}\n\n${EGRESS_PLACEHOLDER_LEGEND_WITH_RESTORE}`,
      },
    );
  }

  lastModelResponse(request: RuntimeRequest): ModelResponse | undefined {
    const working = this.#working.get(request.threadId as string);
    return working?.request.runId === request.runId ? working.lastResponse : undefined;
  }

  commands(lineThreadId: string): readonly ProjectCommand[] {
    return [...(this.#working.get(lineThreadId)?.commands.values() ?? [])];
  }

  toolProgress(request: RuntimeRequest, progress: RemotePiToolProgress): void {
    if (progress.toolName !== COMMAND_TOOL) return;
    const commands = this.#workingOn(request)?.[1].commands;
    if (!commands) return;
    const { toolCallId: id, phase, isError, result } = progress;
    const { command } = (progress.args ?? {}) as { readonly command?: unknown };
    commands.set(id, {
      id,
      text: redactMachineSecrets(String(command ?? "")).slice(0, COMMAND_TEXT_KEPT),
      output: redactMachineSecrets(shownOutput(result)).slice(-COMMAND_OUTPUT_KEPT),
      state: phase !== "ended" ? "running" : isError ? "failed" : "done",
    });
    const [oldest] = commands.keys();
    if (commands.size > COMMANDS_KEPT && oldest !== undefined) commands.delete(oldest);
  }

  async toolResult(request: RuntimeRequest, result: RemotePiToolResult): Promise<void> {
    if (result.isError) return;
    const line = await this.lineOf(request.threadId);
    if (!line) return;
    if (result.toolName === PROJECT_LETTER_TOOL && line.checksThreadId === null)
      return this.#options.onLetter({
        threadId: line.threadId,
        runId: request.runId,
        toolCallId: result.toolCallId,
        letter: (result.result as { readonly details: ProjectLetter }).details,
      });
    if (result.toolName === PROJECT_STEPS_TOOL && line.checksThreadId === null) {
      const { steps } = (result.result as { readonly details: { steps: ProjectStep[] } }).details;
      return this.#options.onSteps({
        threadId: line.threadId,
        runId: request.runId,
        toolCallId: result.toolCallId,
        steps: steps.map(({ text, done }) => ({ text: redactMachineSecrets(text), done })),
      });
    }
    if (result.toolName !== ACCEPTANCE_REPORT_TOOL || line.checksThreadId === null) return;
    const report = (result.result as { readonly details: AcceptanceReport }).details;
    const answer = await this.#options.acceptance.report({
      id: projectCheckId(line.threadId),
      runId: request.runId,
      number: report.requirement,
      outcome: report.outcome,
      reason: report.reason,
      evidence: report.evidence.map(evidenceOf),
    });
    if (!answer.accepted) this.#options.onReportRefused?.(line.threadId, answer.reason);
  }

  runtime(chat: AgentRuntimePort, remote: AgentRuntimePort): AgentRuntimePort {
    const lines = new Set<string>();
    const which = (runId: string) => (lines.has(runId) ? remote : chat);
    const over = (request: RuntimeRequest) => this.#lineOver(request);
    const collect = async (request: RuntimeRequest, line: ProjectLineRecord) => {
      if (line.kind === "online") await this.#online().collect(workRun(request, line.threadId));
      else await this.#options.files?.collect(line, { runId: request.runId });
    };
    const lineOf = (request: RuntimeRequest) => this.lineOf(request.threadId);
    const enter = (threadId: string) => this.#online().enter(threadId);
    const { models } = this.#options;
    return {
      async *run(asked) {
        const line = await lineOf(asked);
        if (!line) {
          yield* chat.run(asked);
          return;
        }
        const request: RuntimeRequest = {
          ...asked,
          thinkingLevel:
            asked.thinkingLevel ?? leastThinkingLevel((await models.resolve(asked.modelRef)).model),
        };
        lines.add(request.runId);
        const leave = line.kind === "online" ? enter(line.threadId) : undefined;
        try {
          for await (const event of remote.run(request)) {
            if (lastEvent(event.type)) await over(request);
            if (event.type === "runtime.completed") await collect(request, line);
            yield event;
          }
        } finally {
          await over(request);
          leave?.();
          lines.delete(request.runId);
        }
      },
      cancel: (runId, reason) => which(runId).cancel(runId, reason),
      pauseForHandover: (limitMs) => {
        chat.pauseForHandover?.(limitMs);
        void this.#handOver(limitMs).then(() => remote.pauseForHandover?.(limitMs));
      },
      idleMs: (runId) => which(runId).idleMs?.(runId),
      noteRound: (runId, note) => which(runId).noteRound?.(runId, note),
      captureStoppedAnswer: async (runId) =>
        (await which(runId).captureStoppedAnswer?.(runId)) ?? null,
    };
  }

  relay(
    admission: ModelInvocationAdmissionResolver,
  ): Pick<ProjectModelRelayOptions, "admit" | "exchange"> {
    return {
      admit: (line, endpoint) => this.#admit(admission, line, endpoint),
      exchange: (line) => {
        const request = this.#working.get(line.line)?.request;
        return this.#options.egress.exchange({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          threadId: request?.threadId ?? null,
          source: "chat",
          purpose: "project",
        });
      },
    };
  }

  #online(): Pick<ProductionOnlineWork, "enter" | "prepare" | "collect"> {
    const { online } = this.#options;
    if (!online) throw new Error("ONLINE_COMPUTER_NOT_CONFIGURED");
    return online;
  }

  async #checkOf(
    line: ProjectLineRecord,
    request: RuntimeRequest,
  ): Promise<{ readonly at: ProjectPiCheck; readonly extension: string }> {
    const { acceptance } = this.#options;
    const id = projectCheckId(line.threadId);
    const added = await acceptance.addRun(id, request.runId);
    if (!added.accepted) throw new Error(added.reason);
    const { version, requirementIds } = added.check;
    if (version === null) throw new Error("ACCEPTANCE_VERSION_MISSING");
    return {
      at: { name: projectCheckPlace(line.threadId), commit: version },
      extension: projectAcceptanceExtension({
        requirements: requirementIds.length,
        wording: REPORT_WORDING,
      }),
    };
  }

  async #computerFree(computer: string, request: RuntimeRequest): Promise<void> {
    const until = Date.now() + (this.#options.runArrivesWithinMs ?? RUN_ARRIVES_WITHIN_MS);
    const taken = () => {
      const working = this.#working.get(computer);
      return working !== undefined && working.request.runId !== request.runId;
    };
    while (taken()) {
      if (Date.now() >= until) throw new Error("PROJECT_COMPUTER_BUSY");
      await paused(this.#options.pollMs ?? POLL_MS);
    }
  }

  #workingOn(request: RuntimeRequest) {
    return [...this.#working].find(([, { request: working }]) => working.runId === request.runId);
  }

  async #lineOver(request: RuntimeRequest): Promise<void> {
    const taken = this.#workingOn(request);
    if (!taken) return;
    const [computer, working] = taken;
    this.#working.delete(computer);
    for (const call of working.calls) call.stop.abort();
    await Promise.all([...working.calls].map((call) => call.over));
  }

  async #handOver(limitMs: number): Promise<void> {
    this.#handingOver = true;
    const calls = [...this.#working.values()].flatMap((working) => [...working.calls]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(calls.map((call) => call.over)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs * HANDOVER_SHARE_FOR_MODEL_CALLS);
      }),
    ]);
    clearTimeout(timer);
  }

  #call(working: WorkingLine): ModelCall {
    let end = () => {};
    const over = new Promise<void>((resolve) => {
      end = resolve;
    });
    const call: ModelCall = {
      stop: new AbortController(),
      over,
      finish: () => {
        working.calls.delete(call);
        end();
      },
    };
    working.calls.add(call);
    return call;
  }

  async #workingLine(line: ProjectLine): Promise<WorkingLine | undefined> {
    if (line.ownerId !== this.#options.ownerId) return undefined;
    if (this.#handingOver) return undefined;
    const until = Date.now() + (this.#options.runArrivesWithinMs ?? RUN_ARRIVES_WITHIN_MS);
    for (;;) {
      const working = this.#working.get(line.line);
      if (working || Date.now() >= until) return working;
      await paused(this.#options.pollMs ?? POLL_MS);
    }
  }

  async #admit(
    admission: ModelInvocationAdmissionResolver,
    line: ProjectLine,
    endpoint: ProjectModelEndpoint,
  ): Promise<ProjectModelAdmission> {
    const working = await this.#workingLine(line);
    if (!working) return SERVICE_AWAY;
    if (working.binding.model.api !== ENDPOINT_APIS[endpoint]) return OTHER_MODEL;
    const call = this.#call(working);
    try {
      const admitted = await this.#admitCall(admission, working, call);
      if (!admitted.allowed) call.finish();
      return admitted;
    } catch (error) {
      call.finish();
      throw error;
    }
  }

  async #admitCall(
    admission: ModelInvocationAdmissionResolver,
    working: WorkingLine,
    call: ModelCall,
  ): Promise<ProjectModelAdmission> {
    const { request, binding } = working;
    const { descriptor, admissionCost, model, resolveSecret } = binding;
    if (!descriptor || !admissionCost || !resolveSecret) return OTHER_MODEL;
    if ((await this.#options.remainingMicros(working.payer)) <= 0)
      return {
        allowed: false,
        httpStatus: 402,
        code: "PROJECT_BUDGET_REACHED",
        message: "这件活花到上限了，已经停下等用户决定",
      };
    if ((await this.#options.modelBackAt?.()) != null)
      return {
        allowed: false,
        httpStatus: 402,
        code: "PROJECT_WAITS_FOR_MODEL",
        message: "剩下的模型额度要留给用户聊天，这件活先停下，恢复了自动接着做",
      };
    const gate = await admission({
      ownerId: request.ownerId,
      agentId: request.agentId,
      runId: request.runId,
      executionLease: request.executionLease,
    });
    const slot = `project-pi:${request.executionLease.executionLeaseId}:${this.#calls++}`;
    const admitted = await gate?.begin({
      modelRef: descriptor.ref,
      provider: descriptor.provider,
      model: descriptor.model,
      modelVersion: descriptor.version,
      dataClassification: request.dataClassification,
      logicalSlot: slot,
      source: "agent-stream",
      ordinal: 1,
      estimatedCostMicros: admissionCost.estimatedCostMicros,
      pricing: admissionCost.pricing,
    });
    if (admitted?.disposition !== "fresh") return SERVICE_AWAY;
    const { permit, identity } = admitted;
    let answeredBy: string | undefined;
    try {
      const secret = await resolveSecret();
      await permit.markStarted();
      return {
        allowed: true,
        model: model.id,
        baseUrl: model.api === ENDPOINT_APIS.messages ? `${model.baseUrl}/v1` : model.baseUrl,
        secret,
        signal: call.stop.signal,
        answered: (response) => {
          answeredBy = response.model ?? undefined;
          working.lastResponse = { ...response, modelRef: descriptor.ref };
          this.#options.onModelResponse(request, working.lastResponse);
        },
        settle: async (outcome) => {
          try {
            if (outcome.kind === "refused" || outcome.kind === "unreached") {
              await permit.settleRejected({
                httpStatus: outcome.kind === "refused" ? outcome.httpStatus : null,
              });
              return;
            }
            await permit.settle({
              ...billed(outcome.usage),
              answeredPricing: answeredPricing(binding, answeredBy),
            });
            await this.#record(working, identity.invocationId, outcome);
          } finally {
            call.finish();
          }
        },
      };
    } catch (error) {
      await permit.releaseReserved().catch(() => undefined);
      throw error;
    }
  }

  async #record(
    { request, binding }: WorkingLine,
    invocationId: string,
    outcome: Extract<ProjectModelOutcome, { readonly kind: "used" | "estimated" }>,
  ): Promise<void> {
    const { usage } = this.#options;
    if (!usage) return;
    try {
      await usage.store.record({
        ownerId: request.ownerId,
        agentId: request.agentId,
        runId: request.runId,
        invocationId,
        purpose: "project",
        source: "agent-stream",
        provider: binding.model.provider,
        model: binding.model.id,
        ...billed(outcome.usage),
        cacheReported: outcome.kind === "used",
        occurredAt: this.#options.now(),
      });
    } catch (error) {
      usage.onFailure(error);
    }
  }
}
