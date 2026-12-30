import { createHash } from "node:crypto";
import type {
  AgentRuntimePort,
  ClockPort,
  JsonObject,
  OwnerTimeZoneReader,
  PayloadProtectorPort,
  PayloadStorePort,
  RunEndingWait,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
  RuntimeToolPort,
  ThreadWaitNoticesPort,
  ToolActionRegistry,
  ToolRecoveryStorePort,
  ToolRecoveryWait,
} from "@himawari-agent/application";
import {
  RECOVERY_BOARD_HEADER,
  RECOVERY_BOARD_LINE,
  RECOVERY_MORE,
  RECOVERY_PROBE_BRIEF,
  renderPrompt,
  TOOL_RECOVERED_EVENT,
  TOOL_RECOVERY_WAIT_CANCEL,
  TOOL_RECOVERY_WAIT_CREATE,
} from "@himawari-agent/prompt-catalog";
import { putPayloadOnce } from "./payload-once.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import { localTime } from "./production-subthreads.js";
import { type ProductionTrials, TRIAL_THREAD_PREFIX } from "./production-trials.js";
import { type RetryBackoffSettings, retryDelayMs } from "./retry-backoff.js";

export const TOOL_RECOVERED_EVENT_KIND = "tool_recovered";
export const RECOVERY_WAIT_CREATE_CAPABILITY_REF = "owner.recovery.wait";
export const RECOVERY_WAIT_CANCEL_CAPABILITY_REF = "owner.recovery.cancel";
export const RECOVERY_TRIAL_KIND = "tool-recovery";
const WAIT_ID_PATTERN = /^r-[0-9a-f]{10}$/u;
const OFFSET_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const RECOVERY_PRIORITY = 8;
const DEFAULT_INTERVAL_MS = 30_000;
const OPEN_LIMIT = 200;
const WHAT_LIMIT = 500;
const REASON_LIMIT = 300;
const TOOL_NAME_LIMIT = 128;
const MESSAGE_ID_LIMIT = 256;
const WORDS_CHARACTERS = 2000;
const LISTED_CHARACTERS = 6000;
const REMEMBERED_RUNS = 200;
const PROBE_BUDGET_MICROS = 1;
const PROBE_WORKED = "这一步做成了，工具好了。";
const PROBE_FAILED = "这一步还是没做成。";

type Scope = Parameters<ToolRecoveryStorePort["read"]>[0];

interface FailedStep {
  readonly tool: string;
  readonly capabilityRef: string;
  readonly arguments: JsonObject;
}

export interface ReadTool {
  readonly tool: string;
  readonly onlyReads: () => Promise<boolean>;
}

export interface RecoveryWaitShown {
  readonly itemId: string;
  readonly what: string;
  readonly tool: string;
  readonly until: string;
}

interface WaitContent {
  readonly runId?: string;
  readonly what: string;
  readonly label: string;
  readonly step: FailedStep;
}

export class ToolRecoveryInputError extends Error {
  readonly code:
    | "RECOVERY_INPUT_INVALID"
    | "RECOVERY_STEP_NOT_FOUND"
    | "RECOVERY_MESSAGE_NOT_OWNERS"
    | "RECOVERY_ITEM_NOT_FOUND";

  constructor(code: ToolRecoveryInputError["code"]) {
    super(code);
    this.name = "ToolRecoveryInputError";
    this.code = code;
  }
}

export function toolRecoveryDescriptors(): RuntimeToolDescriptor[] {
  const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
  return [
    {
      name: "recovery_wait_create",
      capabilityRef: RECOVERY_WAIT_CREATE_CAPABILITY_REF,
      description: TOOL_RECOVERY_WAIT_CREATE.text,
      parameters: {
        type: "object",
        properties: {
          tool: field(TOOL_NAME_LIMIT),
          what: field(WHAT_LIMIT),
          useless_after: field(40),
          owner_message: field(MESSAGE_ID_LIMIT),
        },
        required: ["tool", "what", "useless_after", "owner_message"],
        additionalProperties: false,
      },
    },
    {
      name: "recovery_wait_cancel",
      capabilityRef: RECOVERY_WAIT_CANCEL_CAPABILITY_REF,
      description: TOOL_RECOVERY_WAIT_CANCEL.text,
      parameters: {
        type: "object",
        properties: {
          item: { type: "string", pattern: WAIT_ID_PATTERN.source },
          reason: field(REASON_LIMIT),
        },
        required: ["item", "reason"],
        additionalProperties: false,
      },
    },
  ];
}

export interface ProductionToolRecoveryOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: ToolRecoveryStorePort;
  readonly actions: Pick<ToolActionRegistry, "forTool">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly mainThread: { readonly read: () => Promise<string | undefined> };
  readonly backoff: RetryBackoffSettings;
  readonly random?: () => number;
  readonly intervalMs?: number;
  readonly onFailure?: (error: unknown) => void;
  readonly onChanged?: (threadId: string) => void;
}

function digest(value: unknown, length = 32): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);
}

function stepKey(step: Pick<FailedStep, "capabilityRef" | "arguments">): string {
  return digest([step.capabilityRef, step.arguments]);
}

function textArgument(value: unknown, limit: number): string {
  if (typeof value !== "string") throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
  const trimmed = value.replace(/\s+/gu, " ").trim();
  if (trimmed === "" || [...trimmed].length > limit)
    throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
  return trimmed;
}

function onlyArguments(args: JsonObject, names: readonly string[]): void {
  if (Object.keys(args).some((name) => !names.includes(name)))
    throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
}

function clipped(value: string): string {
  const characters = [...value];
  return characters.length > WORDS_CHARACTERS
    ? `${characters.slice(0, WORDS_CHARACTERS).join("")}…`
    : value;
}

function shownTool({ label, step }: WaitContent): string {
  const app = step.arguments["app"];
  return typeof app === "string" && app !== ""
    ? [...app].slice(0, TOOL_NAME_LIMIT).join("")
    : label;
}

interface Probe {
  readonly controller: AbortController;
  readonly step: string;
  worked: boolean;
}

export class ProductionToolRecovery {
  readonly #options: ProductionToolRecoveryOptions;
  readonly #failed = new Map<string, Map<string, FailedStep & Pick<ReadTool, "onlyReads">>>();
  readonly #probing = new Map<string, Probe>();
  #waitedTools: ReadonlySet<string> = new Set();
  #trials: Pick<ProductionTrials, "start" | "read"> | undefined;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<unknown> | undefined;
  #stopped = true;

  constructor(options: ProductionToolRecoveryOptions) {
    this.#options = options;
  }

  get #scope(): Omit<Scope, "id"> {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId } as Scope;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: TOOL_RECOVERED_EVENT_KIND,
      describe: "坏掉的工具好了，有一件挂着的事",
      externalContent: false,
      fromOwner: false,
      priority: RECOVERY_PRIORITY,
      verbatim: true,
    });
  }

  attachTrials(trials: Pick<ProductionTrials, "start" | "read">): void {
    this.#trials = trials;
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#schedule(0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#running?.catch(() => undefined);
  }

  #schedule(delay: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#running = this.tick()
        .catch((error: unknown) => this.#fail(error))
        .finally(() => {
          this.#running = undefined;
          this.#schedule(this.#options.intervalMs ?? DEFAULT_INTERVAL_MS);
        });
    }, delay);
    this.#timer.unref?.();
  }

  #fail(error: unknown): void {
    try {
      this.#options.onFailure?.(error);
    } catch {}
  }

  async #changed(): Promise<void> {
    try {
      const threadId = await this.#options.mainThread.read();
      if (threadId !== undefined) this.#options.onChanged?.(threadId);
    } catch (error) {
      this.#fail(error);
    }
  }

  repeats(invocation: RuntimeToolInvocation): boolean {
    return this.#probing.get(invocation.runId)?.step === stepKey(invocation);
  }

  async observe(
    invocation: RuntimeToolInvocation,
    { tool, onlyReads }: ReadTool,
    worked: boolean,
  ): Promise<void> {
    const probe = this.#probing.get(invocation.runId);
    if (probe) {
      if (probe.step === stepKey(invocation)) probe.worked = worked;
      return;
    }
    const step: FailedStep = {
      tool,
      capabilityRef: invocation.capabilityRef,
      arguments: invocation.arguments,
    };
    const failed = this.#failed.get(invocation.runId);
    if (!worked) {
      const steps = failed ?? new Map<string, FailedStep & Pick<ReadTool, "onlyReads">>();
      steps.set(tool, { ...step, onlyReads });
      this.#failed.set(invocation.runId, steps);
      if (this.#failed.size > REMEMBERED_RUNS)
        this.#failed.delete(this.#failed.keys().next().value as string);
      return;
    }
    const known = failed?.get(tool);
    if (known && stepKey(known) === stepKey(step)) failed?.delete(tool);
    if (!this.#waitedTools.has(tool)) return;
    const now = this.#options.clock.now();
    await this.#options.store
      .hurry({
        ...this.#scope,
        tool,
        untouchedSince: new Date(
          Date.parse(now) - this.#options.backoff.firstRetryMs,
        ).toISOString(),
        now,
      })
      .catch((error: unknown) => this.#fail(error));
  }

  run(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    if (invocation.capabilityRef === RECOVERY_WAIT_CREATE_CAPABILITY_REF)
      return this.#create(invocation);
    if (invocation.capabilityRef === RECOVERY_WAIT_CANCEL_CAPABILITY_REF)
      return this.#cancel(invocation);
    throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
  }

  async #create(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    onlyArguments(args, ["tool", "what", "useless_after", "owner_message"]);
    const tool = textArgument(args["tool"], TOOL_NAME_LIMIT);
    const what = textArgument(args["what"], WHAT_LIMIT);
    const until = args["useless_after"];
    const messageId = textArgument(args["owner_message"], MESSAGE_ID_LIMIT);
    const now = this.#options.clock.now();
    if (
      typeof until !== "string" ||
      !OFFSET_TIME.test(until) ||
      !(Date.parse(until) > Date.parse(now))
    )
      throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
    const id = `r-${digest([invocation.runId, invocation.toolCallId], 10)}`;
    const failed = this.#failed.get(invocation.runId)?.get(tool);
    const row = this.#options.actions.forTool(tool);
    if (!failed || !row || !(await failed.onlyReads()))
      throw new ToolRecoveryInputError("RECOVERY_STEP_NOT_FOUND");
    const { onlyReads: _confirmed, ...step } = failed;
    const content: WaitContent = {
      runId: invocation.runId,
      what,
      label: row.detail({}, "zh"),
      step,
    };
    const contentRef = `tool-recovery:${id}`;
    await this.#write(contentRef, content);
    const wait = await this.#options.store.wait({
      ...this.#scope,
      id,
      messageId,
      tool,
      contentRef,
      expiresAt: new Date(Date.parse(until)).toISOString(),
      nextTryAt: this.#nextTry(1, now),
      now,
    });
    if (wait === "message_not_owners")
      throw new ToolRecoveryInputError("RECOVERY_MESSAGE_NOT_OWNERS");
    this.#waitedTools = new Set([...this.#waitedTools, tool]);
    return {
      value: {
        waiting: wait.id,
        for: content.label,
        next_try_at: wait.nextTryAt,
        useless_after: wait.expiresAt,
      },
    };
  }

  async #cancel(invocation: RuntimeToolInvocation): Promise<{ readonly value: unknown }> {
    const args = invocation.arguments;
    onlyArguments(args, ["item", "reason"]);
    const id = textArgument(args["item"], 32);
    textArgument(args["reason"], REASON_LIMIT);
    if (!WAIT_ID_PATTERN.test(id)) throw new ToolRecoveryInputError("RECOVERY_INPUT_INVALID");
    if (!(await this.drop(id))) throw new ToolRecoveryInputError("RECOVERY_ITEM_NOT_FOUND");
    return { value: { item: id, status: "cancelled" } };
  }

  async tick(): Promise<void> {
    const { store, clock } = this.#options;
    const now = clock.now();
    if ((await store.expire({ ...this.#scope, now })) > 0) await this.#changed();
    const known = await store.open({ ...this.#scope, limit: OPEN_LIMIT });
    this.#waitedTools = new Set(
      known.filter(({ status }) => status === "waiting").map(({ tool }) => tool),
    );
    for (const wait of known) {
      try {
        if (wait.status === "recovered") await this.#tell(wait);
        else if (wait.trying) await this.#lookAfter(wait);
        else if (wait.nextTryAt <= now) await this.#try(wait);
      } catch (error) {
        this.#fail(error);
      }
    }
  }

  async #try(wait: ToolRecoveryWait): Promise<void> {
    const trials = this.#trials;
    if (!trials) return;
    const started = await this.#options.store.startTry({
      ...this.#scope,
      id: wait.id,
      now: this.#options.clock.now(),
    });
    if (started) await this.#startTrial(trials, started);
  }

  async #startTrial(
    trials: Pick<ProductionTrials, "start">,
    wait: ToolRecoveryWait,
  ): Promise<string> {
    const label = (await this.#content(wait))?.label ?? wait.tool;
    return trials.start({
      key: `${wait.id}:${wait.tries}`,
      kind: RECOVERY_TRIAL_KIND,
      subject: { ref: wait.id, version: String(wait.tries) },
      title: label,
      brief: { text: renderPrompt(RECOVERY_PROBE_BRIEF, { tool: label }) },
      budgetMicros: PROBE_BUDGET_MICROS,
    });
  }

  async #lookAfter(wait: ToolRecoveryWait): Promise<void> {
    const trials = this.#trials;
    if (!trials) return;
    const report = await trials.read(await this.#startTrial(trials, wait));
    if (!report || report.settledAt !== null) await this.#ended(wait.id, wait.tries, false);
  }

  async #ended(id: string, tries: number, worked: boolean): Promise<void> {
    const now = this.#options.clock.now();
    const wait = await this.#options.store.endTry({
      ...this.#scope,
      id,
      worked,
      nextTryAt: this.#nextTry(tries + 1, now),
      now,
    });
    if (wait?.status !== "recovered") return;
    await this.#changed();
    await this.#tell(wait);
  }

  #nextTry(tries: number, now: string): string {
    return new Date(
      Date.parse(now) + retryDelayMs(tries, this.#options.backoff, this.#options.random),
    ).toISOString();
  }

  async #tell(wait: ToolRecoveryWait): Promise<void> {
    const inbox = this.#inbox;
    if (!inbox) return;
    const content = await this.#content(wait);
    const words = await this.#text(wait.messageRef);
    if (content && words !== undefined) {
      const { accepted } = await inbox.submit({
        sourceKind: TOOL_RECOVERED_EVENT_KIND,
        sourceRef: wait.id,
        sourceVersion: "1",
        summary: renderPrompt(TOOL_RECOVERED_EVENT, {
          tool: content.label,
          what: content.what,
          saidAt: localTime(wait.createdAt, this.#options.timeZone.current()),
          words: clipped(words),
        }),
        externalContent: false,
        threadId: null,
      });
      if (!accepted) return;
    }
    await this.#options.store.noteTold({
      ...this.#scope,
      id: wait.id,
      now: this.#options.clock.now(),
    });
  }

  async #waiting(threadId: string): Promise<readonly (ToolRecoveryWait & WaitContent)[]> {
    return threadId === (await this.#options.mainThread.read()) ? this.#listed() : [];
  }

  async #listed(): Promise<readonly (ToolRecoveryWait & WaitContent)[]> {
    const waits = await this.#options.store.list({
      ...this.#scope,
      statuses: ["waiting"],
      limit: OPEN_LIMIT,
    });
    const listed: (ToolRecoveryWait & WaitContent)[] = [];
    for (const wait of waits) {
      const content = await this.#content(wait);
      if (content) listed.push({ ...wait, ...content });
    }
    return listed;
  }

  async shown(): Promise<readonly RecoveryWaitShown[]> {
    return (await this.#listed()).map((wait) => ({
      itemId: wait.id,
      what: wait.what,
      tool: shownTool(wait),
      until: wait.expiresAt,
    }));
  }

  async notices(
    input: Parameters<ThreadWaitNoticesPort["notices"]>[0],
  ): ReturnType<ThreadWaitNoticesPort["notices"]> {
    const { ownerId, agentId } = this.#options;
    const notices = new Map<string, { itemId: string; tool: string }[]>();
    if (input.ownerId !== ownerId || input.agentId !== agentId) return notices;
    const answers = new Map<string, string>();
    for (const { role, runId, id } of input.messages)
      if (role === "agent" && runId) answers.set(runId, id);
    for (const wait of await this.#waiting(input.threadId)) {
      const answer = wait.runId && answers.get(wait.runId);
      if (!answer) continue;
      notices.set(answer, [
        ...(notices.get(answer) ?? []),
        { itemId: wait.id, tool: shownTool(wait) },
      ]);
    }
    return notices;
  }

  async drop(id: string): Promise<boolean> {
    if (!WAIT_ID_PATTERN.test(id)) return false;
    const now = this.#options.clock.now();
    if (await this.#options.store.cancel({ ...this.#scope, id, now })) {
      await this.#changed();
      return true;
    }
    return (await this.#options.store.read({ ...this.#scope, id }))?.status === "cancelled";
  }

  async waitingFor(threadId: string): Promise<readonly RunEndingWait[]> {
    return (await this.#waiting(threadId)).map(({ label, what }) => ({
      kind: "tool",
      title: `${label}：${what}`,
    }));
  }

  async board(threadId: string): Promise<string | undefined> {
    const waits = await this.#waiting(threadId);
    if (waits.length === 0) return undefined;
    const lines: string[] = [];
    let used = 0;
    for (const { id, what, label, tries, expiresAt } of waits) {
      const line = renderPrompt(RECOVERY_BOARD_LINE, {
        item: id,
        what,
        tool: label,
        tries: String(tries),
        until: localTime(expiresAt, this.#options.timeZone.current()),
      });
      if (lines.length > 0 && used + line.length > LISTED_CHARACTERS) break;
      used += line.length;
      lines.push(line);
    }
    return [
      RECOVERY_BOARD_HEADER.text,
      ...lines,
      ...(lines.length < waits.length
        ? [renderPrompt(RECOVERY_MORE, { count: String(waits.length - lines.length) })]
        : []),
    ].join("\n");
  }

  runtime(
    inner: AgentRuntimePort,
    tools: Pick<RuntimeToolPort, "listAuthorized" | "preflight" | "execute">,
    projection: Pick<RuntimeProjectionPort, "captureFinalAnswer">,
  ): AgentRuntimePort {
    const probeOf = (request: RuntimeRequest) => this.#probeOf(request);
    const probe = (request: RuntimeRequest, wait: ToolRecoveryWait) =>
      this.#probe(request, wait, tools);
    const now = () => this.#options.clock.now();
    const capture = inner.captureStoppedAnswer;
    return {
      async *run(request) {
        const wait = await probeOf(request);
        if (wait === undefined) {
          yield* inner.run(request);
          return;
        }
        const worked = wait !== null && (await probe(request, wait));
        const contentRef = await projection.captureFinalAnswer({
          runId: request.runId,
          text: worked ? PROBE_WORKED : PROBE_FAILED,
          dataClassification: "private",
        });
        yield {
          type: "runtime.completed",
          runId: request.runId,
          occurredAt: now(),
          output: { kind: "assistant-answer", contentRef },
        };
      },
      cancel: async (runId, reason) => {
        const probing = this.#probing.get(runId);
        if (probing) probing.controller.abort();
        else await inner.cancel(runId, reason);
      },
      pauseForHandover: (limitMs) => inner.pauseForHandover?.(limitMs),
      idleMs: (runId) => inner.idleMs?.(runId),
      noteRound: (runId, note) => inner.noteRound?.(runId, note),
      ...(capture ? { captureStoppedAnswer: (runId) => capture.call(inner, runId) } : {}),
    };
  }

  async #probeOf(request: RuntimeRequest): Promise<ToolRecoveryWait | null | undefined> {
    const { threadId } = request;
    if (!threadId?.startsWith(TRIAL_THREAD_PREFIX)) return undefined;
    const trial = await this.#trials?.read(threadId);
    if (trial?.kind !== RECOVERY_TRIAL_KIND) return undefined;
    const wait = await this.#options.store.read({ ...this.#scope, id: trial.subject.ref });
    return wait?.status === "waiting" && wait.trying && String(wait.tries) === trial.subject.version
      ? wait
      : null;
  }

  async #probe(
    request: RuntimeRequest,
    wait: ToolRecoveryWait,
    tools: Pick<RuntimeToolPort, "listAuthorized" | "preflight" | "execute">,
  ): Promise<boolean> {
    const step = (await this.#content(wait))?.step;
    if (!step) {
      await this.#ended(wait.id, wait.tries, false);
      return false;
    }
    const probe: Probe = {
      controller: new AbortController(),
      step: stepKey(step),
      worked: false,
    };
    this.#probing.set(request.runId, probe);
    try {
      await this.#repeat(request, wait, step, tools, probe.controller.signal);
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#probing.delete(request.runId);
    }
    await this.#ended(wait.id, wait.tries, probe.worked);
    return probe.worked;
  }

  async #repeat(
    request: RuntimeRequest,
    wait: ToolRecoveryWait,
    step: FailedStep,
    tools: Pick<RuntimeToolPort, "listAuthorized" | "preflight" | "execute">,
    signal: AbortSignal,
  ): Promise<void> {
    const offered = await tools.listAuthorized(request.runId);
    if (!offered.some(({ capabilityRef }) => capabilityRef === step.capabilityRef)) return;
    const invocation: RuntimeToolInvocation = {
      runId: request.runId,
      toolCallId: `recovery:${wait.id}:${wait.tries}`,
      capabilityRef: step.capabilityRef,
      arguments: step.arguments,
      dataClassification: request.dataClassification,
      context: {
        threadId: request.threadId,
        modelRef: request.modelRef,
        executionLease: request.executionLease,
      },
      ...(request.executionDeadlineAt ? { executionDeadlineAt: request.executionDeadlineAt } : {}),
    };
    if ((await tools.preflight(invocation)).allowed) await tools.execute(invocation, { signal });
  }

  #write(ref: string, content: WaitContent): Promise<void> {
    return putPayloadOnce(this.#options.payloads, ref, () =>
      this.#options.protector.protect({
        ownerId: this.#options.ownerId as never,
        agentId: this.#options.agentId as never,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(content)),
        createdAt: this.#options.clock.now(),
      }),
    );
  }

  async #content({ contentRef }: ToolRecoveryWait): Promise<WaitContent | undefined> {
    const stored = await this.#text(contentRef);
    return stored === undefined ? undefined : (JSON.parse(stored) as WaitContent);
  }

  async #text(ref: string): Promise<string | undefined> {
    const payload = await this.#options.payloads.get(ref as never);
    if (!payload) return undefined;
    return new TextDecoder().decode(
      await this.#options.protector.unprotect({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        payload,
      } as never),
    );
  }
}
