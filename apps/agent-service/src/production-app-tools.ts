import { createHash } from "node:crypto";
import {
  ACTION_WITHDRAWN_ERROR_CODE,
  type ActionLedgerSettledState,
  type AppToolEffect,
  type JsonObject,
  type ProductConfiguration,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import {
  type AppConfirmation,
  AppConfirmationUnsupportedError,
  type AppTool,
  type AppToolConfirmation,
  type ProductionAppConnections,
} from "@himawari-agent/platform-node";
import {
  TOOL_APP_ACTION,
  TOOL_APP_ACTION_ACTION,
  TOOL_APP_ACTION_APP,
  TOOL_APP_ACTION_ARGUMENTS,
  TOOL_APP_ACTION_CODE,
  TOOL_APP_ACTION_TOOL,
  TOOL_RESULT_APP_ACTION_DESCRIBE,
  TOOL_RESULT_APP_ACTION_FAILED,
  TOOL_RESULT_APP_ACTION_INVALID,
  TOOL_RESULT_APP_ACTION_NO_APP,
  TOOL_RESULT_APP_ACTION_NOT_CONNECTED,
  TOOL_RESULT_APP_ACTION_RESULT,
  TOOL_RESULT_APP_ACTION_UNKNOWN,
  TOOL_RESULT_APP_ACTION_UNSUPPORTED,
  TOOL_RESULT_APP_CODE_ERROR,
  TOOL_RESULT_APP_CODE_NOT_REPEATABLE,
  TOOL_RESULT_APP_CODE_RESULT,
  TOOL_RESULT_APP_CODE_TIMEOUT,
  TOOL_RESULT_APP_CODE_UNAVAILABLE,
} from "@himawari-agent/prompt-catalog";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { type AppCallWording, plainAppCallWording } from "./app-call-wording.js";
import {
  APP_CODE_PLANNED_TEXT,
  APP_CODE_RUNNER_ARGV,
  type AppCodeRecordedCall,
  type AppCodeRunnerAnswer,
  appToolSignature,
  parseRunnerAnswer,
} from "./app-code-runner.js";
import { type AppCallConsequence, AppToolEffects, type AppToolOf } from "./app-tool-effects.js";
import type { AppCardText } from "./app-tool-words.js";
import { type AskToConnect, appToConnect, connectNote } from "./production-connect-asks.js";

export const APP_ACTION_CAPABILITY_REF = "app.action";
export const APP_ACTION_EXTERNAL_ORIGIN = "app_action";
export const APP_ACTIONS = ["describe", "call", "run"] as const;

const ARGUMENT_KEYS = new Set(["action", "app", "tool", "arguments", "code"]);
const SUMMARY_LIMIT = 300;
const TEXT_LIMIT = 30_000;

export type AppConnectionsForTools = Pick<
  ProductionAppConnections,
  "list" | "definition" | "tools" | "call"
>;

export interface AppCallAccess {
  readonly app: string;
  readonly title: string;
  readonly tool: string;
  readonly arguments: JsonObject;
  readonly effect: AppToolEffect;
  readonly card: AppCardText | null;
}

export interface AppCodeBatchRow {
  readonly step: string;
  readonly access: AppCallAccess;
}

export interface AppActionHooks {
  readonly connect?: AskToConnect;
  readonly refuseSecrets?: (title: string, values: JsonObject) => Promise<void>;
  readonly authorize: (access: AppCallAccess, step?: string, batch?: string) => Promise<void>;
  readonly coveredByAllowance?: (access: AppCallAccess, step: string) => Promise<boolean>;
  readonly authorizeBatch?: (batch: string, rows: readonly AppCodeBatchRow[]) => Promise<void>;
  readonly confirm: (
    access: AppCallAccess,
    confirmation: AppConfirmation,
    step: string,
    declined: () => Promise<void>,
  ) => Promise<void>;
  readonly markExternalContent: () => Promise<void>;
  readonly recall?: (key: string) => Promise<unknown>;
  readonly record?: (key: string, value: unknown) => Promise<void>;
  readonly settle?: (
    outcome: { readonly state: ActionLedgerSettledState; readonly errorCode: string | null },
    step?: string,
  ) => Promise<void>;
}

export interface AppCodeComputerResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  readonly truncated: boolean;
}

export interface AppCodeComputer {
  exec(input: {
    readonly ownerId: string;
    readonly argv: readonly string[];
    readonly stdin: Uint8Array;
    readonly allowedDomains: readonly string[];
    readonly deadlineAt: string;
    readonly maxOutputBytes: number;
  }): Promise<AppCodeComputerResult>;
}

export class AppToolError extends Error {
  readonly code: ToolFailureCode;
  readonly note: string;
  constructor(code: ToolFailureCode, note: string) {
    super(code);
    this.name = "AppToolError";
    this.code = code;
    this.note = note;
  }
}

type AppCallResult = Exclude<
  NonNullable<Awaited<ReturnType<AppConnectionsForTools["call"]>>>,
  AppToolConfirmation
>;
const NOT_CONNECTED = "APP_ACTION_NOT_CONNECTED";
const CONFIRMATION_ROUNDS = 3;
const confirmationKey = (step: string, round: number) => `app-confirm:${step}:${round}`;
const invalid = () => new AppToolError("APP_ACTION_INVALID", TOOL_RESULT_APP_ACTION_INVALID.text);
const unknown = () => new AppToolError("APP_ACTION_UNKNOWN", TOOL_RESULT_APP_ACTION_UNKNOWN.text);
const notConnected = () =>
  new AppToolError(NOT_CONNECTED, TOOL_RESULT_APP_ACTION_NOT_CONNECTED.text);
const isNotConnected = (error: unknown) =>
  error instanceof AppToolError && error.code === NOT_CONNECTED;
const failed = () => new AppToolError("APP_ACTION_FAILED", TOOL_RESULT_APP_ACTION_FAILED.text);
const unsupported = () =>
  new AppToolError("APP_ACTION_UNSUPPORTED", TOOL_RESULT_APP_ACTION_UNSUPPORTED.text);

export function appToolDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: "app_action",
      capabilityRef: APP_ACTION_CAPABILITY_REF,
      description: TOOL_APP_ACTION.text,
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [...APP_ACTIONS],
            description: TOOL_APP_ACTION_ACTION.text,
          },
          app: { type: "string", description: TOOL_APP_ACTION_APP.text },
          tool: { type: "string", description: TOOL_APP_ACTION_TOOL.text },
          arguments: { type: "object", description: TOOL_APP_ACTION_ARGUMENTS.text },
          code: { type: "string", description: TOOL_APP_ACTION_CODE.text },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  ];
}

interface Request {
  readonly action: (typeof APP_ACTIONS)[number];
  readonly app?: string;
  readonly tool?: string;
  readonly arguments: JsonObject;
  readonly code?: string;
}

export function appReportedError(value: unknown): boolean {
  return (value as { readonly isError?: unknown } | null)?.isError === true;
}

function parse(input: JsonObject): Request {
  if (Object.keys(input).some((key) => !ARGUMENT_KEYS.has(key))) throw invalid();
  const { action, app, tool } = input;
  const values = input["arguments"];
  if (!APP_ACTIONS.includes(action as Request["action"])) throw invalid();
  if (app !== undefined && typeof app !== "string") throw invalid();
  if (tool !== undefined && typeof tool !== "string") throw invalid();
  if (
    values !== undefined &&
    (values === null || typeof values !== "object" || Array.isArray(values))
  )
    throw invalid();
  if (action === "call" && (app === undefined || tool === undefined)) throw invalid();
  const code = input["code"];
  if (code !== undefined && typeof code !== "string") throw invalid();
  if ((action === "run") !== (code !== undefined)) throw invalid();
  if (
    action === "run" &&
    (code === "" || app !== undefined || tool !== undefined || values !== undefined)
  )
    throw invalid();
  return {
    action: action as Request["action"],
    ...(app === undefined ? {} : { app }),
    ...(tool === undefined ? {} : { tool }),
    arguments: (values ?? {}) as JsonObject,
    ...(code === undefined ? {} : { code }),
  };
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function content(items: readonly unknown[]): readonly unknown[] {
  let budget = TEXT_LIMIT;
  return items.map((item) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const type = typeof entry["type"] === "string" ? entry["type"] : "unknown";
    const resource = entry["resource"] as Record<string, unknown> | undefined;
    const text =
      typeof entry["text"] === "string"
        ? entry["text"]
        : typeof resource?.["text"] === "string"
          ? resource["text"]
          : undefined;
    if (text === undefined) return { type };
    const kept = clip(text, Math.max(budget, 0));
    budget -= kept.length;
    return { type, text: kept };
  });
}

interface AppDefinition {
  readonly name: string;
  readonly title: string;
}

type AppCallDecided = AppCallConsequence & { readonly card?: AppCardText | null };

const subjectOf = (definition: AppDefinition, tool: AppTool): AppToolOf => ({
  app: definition.name,
  title: definition.title,
  tool,
});

export class ProductionAppTools {
  readonly #connections: AppConnectionsForTools;
  readonly #code: { readonly computer: AppCodeComputer; readonly ownerId: string } | undefined;
  readonly #effects: AppToolEffects;
  readonly #wording: Pick<AppCallWording, "card" | "learn">;

  constructor(options: {
    readonly connections: AppConnectionsForTools;
    readonly code?: { readonly computer: AppCodeComputer; readonly ownerId: string };
    readonly effects?: AppToolEffects;
    readonly wording?: Pick<AppCallWording, "card" | "learn">;
  }) {
    this.#connections = options.connections;
    this.#code = options.code;
    this.#effects = options.effects ?? new AppToolEffects();
    this.#wording = options.wording ?? plainAppCallWording();
  }

  async run(call: RuntimeToolInvocation, hooks: AppActionHooks): Promise<unknown> {
    const request = parse(call.arguments);
    if (request.action === "describe") return this.#describe(request, hooks);
    if (request.action === "run") return this.#runCode(call, request.code ?? "", hooks);
    return this.#call(call.toolCallId, request as Request & { app: string; tool: string }, hooks);
  }

  async onlyReads(input: JsonObject): Promise<boolean> {
    let request: Request;
    try {
      request = parse(input);
    } catch {
      return false;
    }
    if (request.action === "describe") return true;
    if (request.action === "run") return false;
    const definition = await this.#connections.definition(request.app as string);
    if (!definition) return false;
    let tools: readonly AppTool[] | undefined;
    try {
      tools = await this.#connections.tools(definition.name);
    } catch {
      return true;
    }
    const tool = tools?.find(({ name }) => name === request.tool);
    if (tool === undefined) return false;
    const { asks } = await this.#effects.of(subjectOf(definition, tool), request.arguments);
    return !asks;
  }

  async #toolsOrCard(app: AppDefinition, hooks: AppActionHooks): Promise<readonly AppTool[]> {
    try {
      return await this.#tools(app.name);
    } catch (error) {
      if (!hooks.connect || !isNotConnected(error)) throw error;
      const listed = (await this.#connections.list()).find(({ name }) => name === app.name);
      const answer = await hooks.connect(
        appToConnect(app, listed?.status === "disconnected" ? "never" : "expired"),
      );
      throw new AppToolError(NOT_CONNECTED, connectNote(answer, app.title));
    }
  }

  async #tools(app: string): Promise<readonly AppTool[]> {
    let tools: readonly AppTool[] | undefined;
    try {
      tools = await this.#connections.tools(app);
    } catch {
      throw failed();
    }
    if (!tools) throw notConnected();
    return tools;
  }

  async #describe(request: Request, hooks: AppActionHooks): Promise<unknown> {
    const listed = [...(await this.#connections.list())].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    if (listed.length === 0)
      throw new AppToolError("APP_ACTION_NO_APP", TOOL_RESULT_APP_ACTION_NO_APP.text);
    if (request.app !== undefined) {
      const definition = await this.#connections.definition(request.app);
      if (!definition) throw unknown();
      const tools = await this.#toolsOrCard(definition, hooks);
      const chosen =
        request.tool === undefined ? tools : tools.filter(({ name }) => name === request.tool);
      if (chosen.length === 0) throw unknown();
      await hooks.markExternalContent();
      return {
        note: TOOL_RESULT_APP_ACTION_DESCRIBE.text,
        apps: [
          {
            app: definition.name,
            title: definition.title,
            status: "connected",
            tools: await Promise.all(
              chosen.map(async (tool) => ({
                name: tool.name,
                description: tool.description,
                asksOwner: await this.#effects.asksBeforeUse(subjectOf(definition, tool)),
                inputSchema: tool.inputSchema,
                code: appToolSignature(definition.name, tool.name, tool.inputSchema),
              })),
            ),
          },
        ],
      };
    }
    const apps = [];
    for (const connection of listed) {
      if (connection.status !== "connected") {
        apps.push({ app: connection.name, title: connection.title, status: connection.status });
        continue;
      }
      let tools: readonly AppTool[] | undefined;
      try {
        tools = await this.#connections.tools(connection.name);
      } catch {
        tools = undefined;
      }
      if (!tools) {
        apps.push({ app: connection.name, title: connection.title, status: "needs_reconnect" });
        continue;
      }
      const subjects = tools.map((tool) => subjectOf(connection, tool));
      apps.push({
        app: connection.name,
        title: connection.title,
        status: "connected",
        tools: await Promise.all(
          subjects.map(async (subject) => ({
            name: subject.tool.name,
            description: clip(subject.tool.description, SUMMARY_LIMIT),
            asksOwner: await this.#effects.asksBeforeUse(subject),
          })),
        ),
      });
    }
    if (apps.some((app) => "tools" in app)) await hooks.markExternalContent();
    return { note: TOOL_RESULT_APP_ACTION_DESCRIBE.text, apps };
  }

  async #call(
    toolCallId: string,
    request: Request & { readonly app: string; readonly tool: string },
    hooks: AppActionHooks,
  ): Promise<unknown> {
    const { definition, tool } = await this.#find(request.app, request.tool, hooks);
    const result = await this.#invoke(definition, tool, request.arguments, hooks, toolCallId);
    return {
      note: TOOL_RESULT_APP_ACTION_RESULT.text,
      app: definition.name,
      tool: tool.name,
      isError: result.isError,
      content: content(result.content),
    };
  }

  async #find(app: string, name: string, hooks?: AppActionHooks) {
    const definition = await this.#connections.definition(app);
    if (!definition) throw unknown();
    const tools = await (hooks ? this.#toolsOrCard(definition, hooks) : this.#tools(app));
    const tool = tools.find((entry) => entry.name === name);
    if (!tool) throw unknown();
    return { definition, tool };
  }

  async #weigh(
    definition: AppDefinition,
    tool: AppTool,
    values: JsonObject,
    hooks: AppActionHooks,
    callId: string,
  ): Promise<{ readonly access: AppCallAccess; readonly consequence: AppCallConsequence }> {
    await hooks.refuseSecrets?.(definition.title, values);
    const subject = subjectOf(definition, tool);
    const decidedKey = `app-consequence:${callId}`;
    const decided = (await hooks.recall?.(decidedKey)) as AppCallDecided | undefined;
    const { card = null, ...consequence } = decided ?? (await this.#decide(subject, values));
    if (!decided && consequence.asks) await hooks.record?.(decidedKey, { ...consequence, card });
    const access = { app: subject.app, title: subject.title, tool: tool.name, arguments: values };
    return { access: { ...access, effect: consequence.effect, card }, consequence };
  }

  async #decide(subject: AppToolOf, values: JsonObject): Promise<AppCallDecided> {
    const consequence = await this.#effects.of(subject, values);
    const { asks, effect } = consequence;
    return {
      ...consequence,
      card: asks ? await this.#wording.card(subject, values, effect) : null,
    };
  }

  async #invoke(
    definition: AppDefinition,
    tool: AppTool,
    values: JsonObject,
    hooks: AppActionHooks,
    callId: string,
    step?: string,
    batch?: string,
  ): Promise<AppCallResult> {
    const { recall, record } = hooks;
    const { access, consequence } = await this.#weigh(definition, tool, values, hooks, callId);
    const asked = consequence.asks;
    let round = 0;
    let confirmation: AppConfirmation | undefined;
    for (; round < CONFIRMATION_ROUNDS; round += 1) {
      const earlier = await recall?.(confirmationKey(callId, round));
      if (earlier === undefined) break;
      confirmation = earlier as AppConfirmation;
    }
    if (asked && !confirmation) await hooks.authorize(access, step, batch);
    if (consequence.rememberAgreement) await this.#effects.agree(subjectOf(definition, tool));
    const settle = async (state: ActionLedgerSettledState, errorCode: string | null) => {
      if (asked) await hooks.settle?.({ state, errorCode }, step);
    };
    await hooks.markExternalContent();
    let result: AppCallResult | undefined;
    for (;;) {
      if (confirmation) {
        const card = confirmationKey(callId, round - 1);
        const sent = `${card}:sent`;
        if ((await recall?.(sent)) !== undefined) {
          await settle("unknown", "APP_ACTION_FAILED");
          throw failed();
        }
        await hooks.confirm(access, confirmation, card, () => settle("not_done", "OWNER_DENIED"));
        await record?.(sent, true);
      }
      let answer: Awaited<ReturnType<AppConnectionsForTools["call"]>>;
      try {
        answer = await this.#connections.call(definition.name, tool.name, values, confirmation);
      } catch (error) {
        const refused = error instanceof AppConfirmationUnsupportedError;
        await settle(
          refused ? "not_done" : "unknown",
          refused ? "APP_ACTION_UNSUPPORTED" : "APP_ACTION_FAILED",
        );
        throw refused ? unsupported() : failed();
      }
      if (!answer || !("confirmation" in answer)) {
        result = answer;
        break;
      }
      if (!record || round >= CONFIRMATION_ROUNDS) {
        await settle("not_done", "APP_ACTION_UNSUPPORTED");
        throw unsupported();
      }
      confirmation = answer.confirmation;
      await record(confirmationKey(callId, round), confirmation);
      round += 1;
    }
    if (!result) {
      await settle("not_done", "APP_NOT_CONNECTED");
      throw notConnected();
    }
    if (!result.isError) await this.#wording.learn(definition.name, result.content);
    await settle(
      result.isError ? "not_done" : "done",
      result.isError ? "APP_REPORTED_ERROR" : null,
    );
    return result;
  }

  async #runCode(call: RuntimeToolInvocation, code: string, hooks: AppActionHooks) {
    const runner = this.#code;
    const { recall, record } = hooks;
    if (!runner || !recall || !record)
      throw new AppToolError("APP_CODE_UNAVAILABLE", TOOL_RESULT_APP_CODE_UNAVAILABLE.text);
    const deadlineAt = call.executionDeadlineAt;
    if (deadlineAt === undefined) throw timedOut();
    const planned = hooks.authorizeBatch ? await this.#batch(call, code, hooks) : undefined;
    if (planned && "result" in planned) return planned.result;
    const batches = planned?.batches ?? new Map<string, string>();
    const notMade = new Set(batches.keys());
    const settleNotMade = async (seq?: number) => {
      for (const step of [...notMade]) {
        if (seq !== undefined && !step.startsWith(codeStepPrefix(call, seq))) continue;
        notMade.delete(step);
        await hooks.settle?.({ state: "not_done", errorCode: "APP_CODE_CALL_NOT_MADE" }, step);
      }
    };
    const reached = async (seq: number, step: string) => {
      notMade.delete(step);
      await settleNotMade(seq);
    };
    try {
      const finished = await this.#replay(call, code, hooks, batches, reached);
      await settleNotMade();
      return finished;
    } catch (error) {
      if (error instanceof AppToolError) await settleNotMade();
      throw error;
    }
  }

  async #replay(
    call: RuntimeToolInvocation,
    code: string,
    hooks: AppActionHooks,
    batches: ReadonlyMap<string, string>,
    reached: (seq: number, step: string) => Promise<void>,
  ): Promise<Record<string, unknown>> {
    const runner = this.#code;
    const { recall, record } = hooks;
    const deadlineAt = call.executionDeadlineAt;
    if (!runner || !recall || !record || deadlineAt === undefined) throw failed();
    const calls: AppCodeRecordedCall[] = [];
    for (;;) {
      const answer = await this.#execute(runner, { code, calls, logLimit: TEXT_LIMIT }, deadlineAt);
      const finished = finishedRun(answer, calls);
      if (finished) return finished;
      if (answer.status !== "call") throw failed();
      if (answer.seq !== calls.length) throw failed();
      const step = codeStep(call, answer);
      await reached(answer.seq, step);
      const recorded = (await recall(step)) as AppCodeRecordedCall | undefined;
      if (recorded) {
        calls.push(recorded);
        continue;
      }
      const started = `${step}:started`;
      if (
        (await recall(started)) !== undefined &&
        (await recall(confirmationKey(step, 0))) === undefined
      )
        throw failed();
      const outcome = await this.#codeCall(answer, hooks, step, () => record(started, true), {
        batch: batches.get(step),
      });
      if (outcome === "planned") throw failed();
      await record(step, outcome);
      calls.push(outcome);
    }
  }

  async #batch(
    call: RuntimeToolInvocation,
    code: string,
    hooks: AppActionHooks,
  ): Promise<
    { readonly batches: ReadonlyMap<string, string> } | { readonly result: unknown } | undefined
  > {
    const { recall, record, authorizeBatch, coveredByAllowance } = hooks;
    const runner = this.#code;
    const deadlineAt = call.executionDeadlineAt;
    if (!runner || !recall || !record || !authorizeBatch || deadlineAt === undefined)
      return undefined;
    const planKey = `app-code-batch:${call.toolCallId}`;
    let rows = (await recall(planKey)) as readonly AppCodeBatchRow[] | undefined;
    if (rows === undefined) {
      const planned: AppCodeBatchRow[] = [];
      const calls: AppCodeRecordedCall[] = [];
      for (;;) {
        const answer = await this.#execute(
          runner,
          { code, calls, logLimit: TEXT_LIMIT },
          deadlineAt,
        );
        const finished = finishedRun(answer, calls);
        if (finished && planned.length === 0) return { result: finished };
        if (finished) break;
        if (answer.status !== "call" || answer.seq !== calls.length) throw failed();
        const step = codeStep(call, answer);
        const recorded = (await recall(step)) as AppCodeRecordedCall | undefined;
        if (recorded) {
          calls.push(recorded);
          continue;
        }
        const started = `${step}:started`;
        if ((await recall(started)) !== undefined) break;
        const outcome = await this.#codeCall(answer, hooks, step, () => record(started, true), {
          plan: planned,
        });
        if (outcome === "planned") {
          calls.push({
            app: answer.app,
            tool: answer.tool,
            arguments: answer.arguments,
            text: APP_CODE_PLANNED_TEXT,
          });
          continue;
        }
        await record(step, outcome);
        calls.push(outcome);
      }
      rows = planned;
      await record(planKey, rows);
      rows = ((await recall(planKey)) as readonly AppCodeBatchRow[] | undefined) ?? rows;
    }
    if (rows.length === 0) return undefined;
    const allowedStepsKey = `${planKey}:allowed-steps`;
    let allowedSteps = (await recall(allowedStepsKey)) as readonly string[] | undefined;
    if (allowedSteps === undefined) {
      const covered: string[] = [];
      for (const { step, access } of rows)
        if (await coveredByAllowance?.(access, step)) covered.push(step);
      await record(allowedStepsKey, covered);
      allowedSteps = ((await recall(allowedStepsKey)) as readonly string[] | undefined) ?? covered;
    }
    const batches = new Map<string, string>();
    for (const group of batchGroups(rows, new Set(allowedSteps))) {
      const key = `${planKey}:${createHash("sha256")
        .update(JSON.stringify(group.map(({ step }) => step)))
        .digest("hex")
        .slice(0, 32)}`;
      const allowedKey = `${key}:allowed`;
      if ((await recall(allowedKey)) === undefined) {
        await authorizeBatch(key, group);
        await record(allowedKey, true);
      }
      for (const { step } of group) batches.set(step, key);
    }
    return { batches };
  }

  async #codeCall(
    answer: Extract<AppCodeRunnerAnswer, { status: "call" }>,
    hooks: AppActionHooks,
    step: string,
    starting: () => Promise<void>,
    mode: { readonly plan?: AppCodeBatchRow[]; readonly batch?: string | undefined } = {},
  ): Promise<AppCodeRecordedCall | "planned"> {
    const base = { app: answer.app, tool: answer.tool, arguments: answer.arguments };
    let found: { readonly definition: AppDefinition; readonly tool: AppTool };
    try {
      found = await this.#find(answer.app, answer.tool);
    } catch (error) {
      if (error instanceof AppToolError) return { ...base, error: `${error.code}: ${error.note}` };
      throw error;
    }
    const gated: AppActionHooks = {
      ...hooks,
      markExternalContent: async () => {
        await hooks.markExternalContent();
        await starting();
      },
    };
    if (mode.plan) {
      const { access, consequence } = await this.#weigh(
        found.definition,
        found.tool,
        answer.arguments,
        hooks,
        step,
      );
      if (consequence.asks) {
        mode.plan.push({ step, access });
        return "planned";
      }
    }
    let result: AppCallResult;
    try {
      result = await this.#invoke(
        found.definition,
        found.tool,
        answer.arguments,
        gated,
        step,
        step,
        mode.batch,
      );
    } catch (error) {
      if (error instanceof AppToolError && error.code === ACTION_WITHDRAWN_ERROR_CODE)
        return { ...base, error: `${error.code}: ${error.note}` };
      throw error;
    }
    const text = joinedText(result.content);
    return result.isError
      ? { ...base, error: text || "the app reported an error" }
      : { ...base, text };
  }

  async #execute(
    runner: { readonly computer: AppCodeComputer; readonly ownerId: string },
    request: {
      readonly code: string;
      readonly calls: readonly AppCodeRecordedCall[];
      readonly logLimit: number;
    },
    deadlineAt: string,
  ): Promise<AppCodeRunnerAnswer> {
    let result: AppCodeComputerResult;
    try {
      result = await runner.computer.exec({
        ownerId: runner.ownerId,
        argv: APP_CODE_RUNNER_ARGV,
        stdin: new TextEncoder().encode(JSON.stringify(request)),
        allowedDomains: [],
        deadlineAt,
        maxOutputBytes: TEXT_LIMIT * 8,
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "COMPUTER_DEADLINE_PASSED")
        throw timedOut();
      throw new AppToolError("APP_CODE_UNAVAILABLE", TOOL_RESULT_APP_CODE_UNAVAILABLE.text);
    }
    if (result.exitCode === TIMEOUT_EXIT_CODE) throw timedOut();
    const answer = result.truncated
      ? undefined
      : parseRunnerAnswer(new TextDecoder().decode(result.stdout));
    if (!answer) throw new AppToolError("APP_CODE_FAILED", TOOL_RESULT_APP_CODE_ERROR.text);
    return answer;
  }
}

function batchGroups(
  rows: readonly AppCodeBatchRow[],
  allowed: ReadonlySet<string>,
): readonly (readonly AppCodeBatchRow[])[] {
  const asking = rows.filter(({ step }) => !allowed.has(step));
  const byTool = new Map<string, AppCodeBatchRow[]>();
  for (const row of rows) {
    if (!allowed.has(row.step)) continue;
    const tool = JSON.stringify([row.access.app, row.access.tool]);
    byTool.set(tool, [...(byTool.get(tool) ?? []), row]);
  }
  return [...(asking.length > 0 ? [asking] : []), ...byTool.values()];
}

const TIMEOUT_EXIT_CODE = 124;

const timedOut = () => new AppToolError("APP_CODE_TIMEOUT", TOOL_RESULT_APP_CODE_TIMEOUT.text);

function finishedRun(
  answer: AppCodeRunnerAnswer,
  calls: readonly AppCodeRecordedCall[],
): Record<string, unknown> | undefined {
  const summary = calls.map(({ app, tool, error }) => ({
    app,
    tool,
    isError: error !== undefined,
  }));
  if (answer.status === "done")
    return {
      note: TOOL_RESULT_APP_CODE_RESULT.text,
      value: clipValue(answer.value),
      logs: clipLogs(answer.logs),
      calls: summary,
    };
  if (answer.status === "error")
    return {
      note: TOOL_RESULT_APP_CODE_ERROR.text,
      error: clip(answer.message, SUMMARY_LIMIT * 4),
      logs: clipLogs(answer.logs),
      calls: summary,
    };
  if (answer.status === "not_repeatable")
    throw new AppToolError("APP_CODE_NOT_REPEATABLE", TOOL_RESULT_APP_CODE_NOT_REPEATABLE.text);
  return undefined;
}

function codeStepPrefix(call: RuntimeToolInvocation, seq: number): string {
  return `app-code:${call.toolCallId}:${seq}:`;
}

function codeStep(
  call: RuntimeToolInvocation,
  answer: {
    readonly seq: number;
    readonly app: string;
    readonly tool: string;
    readonly arguments: JsonObject;
  },
): string {
  return `${codeStepPrefix(call, answer.seq)}${stepDigest(answer)}`;
}

function stepDigest(answer: {
  readonly app: string;
  readonly tool: string;
  readonly arguments: JsonObject;
}) {
  return createHash("sha256")
    .update(JSON.stringify([answer.app, answer.tool, canonical(answer.arguments)]))
    .digest("hex")
    .slice(0, 32);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

function joinedText(items: readonly unknown[]): string {
  return items
    .map((item) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      const resource = entry["resource"] as Record<string, unknown> | undefined;
      return typeof entry["text"] === "string"
        ? entry["text"]
        : typeof resource?.["text"] === "string"
          ? resource["text"]
          : "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function clipValue(value: unknown): unknown {
  const text = JSON.stringify(value) ?? "null";
  return text.length > TEXT_LIMIT ? clip(text, TEXT_LIMIT) : value;
}

function clipLogs(lines: readonly string[]): readonly string[] {
  let budget = TEXT_LIMIT;
  const kept: string[] = [];
  for (const line of lines) {
    if (budget <= 0) break;
    const piece = clip(line, budget);
    kept.push(piece);
    budget -= piece.length;
  }
  return kept;
}

export function configuredAppCode(
  configuration: Pick<ProductConfiguration, "ownerId" | "runPolicy">,
): { readonly computer: AppCodeComputer; readonly ownerId: string } | undefined {
  const computers = configuration.runPolicy?.userComputers;
  if (!computers) return undefined;
  return { computer: new UserComputerClient(computers.socketPath), ownerId: configuration.ownerId };
}
