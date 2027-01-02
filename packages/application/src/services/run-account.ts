import type { AgentId, OwnerId, RunId } from "@himawari-agent/domain";
import { storedClassification } from "@himawari-agent/domain";
import { redactObservation } from "@himawari-agent/sensitive-capture";
import type {
  RuntimeEndCallDescriptor,
  RuntimeOwnerTellDescriptor,
  RuntimeReplySkipDescriptor,
  RuntimeToolSearchDescriptor,
} from "../ports/intelligence.js";
import type {
  PayloadProtectorPort,
  PayloadStorePort,
  TraceStorePort,
} from "../ports/observability.js";
import { toolResultOutcome } from "../ports/run-observations.js";
import { isModelVisible } from "./model-visibility.js";
import { deviceActionLeftToOwner } from "./phone-errand.js";

export const OWNER_TELL_TOOL_NAME: RuntimeOwnerTellDescriptor["name"] = "user_tell";
export const REPLY_SKIP_TOOL_NAME: RuntimeReplySkipDescriptor["name"] = "reply_skip";
export const END_CALL_TOOL_NAME: RuntimeEndCallDescriptor["name"] = "end_call";
const QUIET_ENDINGS: ReadonlySet<unknown> = new Set([REPLY_SKIP_TOOL_NAME, END_CALL_TOOL_NAME]);
const DEVICE_ACTION_TOOL_NAME = "device_action";
const TOOL_SEARCH_TOOL_NAME: RuntimeToolSearchDescriptor["name"] = "tool_search";
export const RESULTS_NOT_TOLD = "results_not_told";

const READ_PAGE = 500;
const RETAINED_RUNS = 50;
const RETAINED_ARGUMENT_CHARACTERS = 500;
export const RETAINED_RESULT_CHARACTERS = 1_500;
const RETAINED_RESULT_END_CHARACTERS = 400;
const LEFT_OUT = "\n…\n";
const MAIN_THREAD_TELL_TOOL_NAME = "main_thread_notify";
const TELLING_TOOLS: ReadonlySet<string> = new Set([
  OWNER_TELL_TOOL_NAME,
  REPLY_SKIP_TOOL_NAME,
  END_CALL_TOOL_NAME,
  MAIN_THREAD_TELL_TOOL_NAME,
]);
const SILENT_TOOLS: ReadonlySet<string> = new Set([...TELLING_TOOLS, TOOL_SEARCH_TOOL_NAME]);
const HANDED_BACK_CODES: ReadonlySet<string> = new Set([
  "BROWSER_CARD_WANTED",
  "BROWSER_CARD_DIFFERS",
  "BROWSER_CARD_NOT_CHECKED",
  "BROWSER_CARD_OWNERS_STEP",
  "BROWSER_SIGN_UP_REFUSED",
  "VAULT_ASK_AGAIN",
]);
const FINISHED_REPLIES: ReadonlySet<unknown> = new Set(["stop", "toolUse"]);

export interface SaidWords {
  readonly timestamp: unknown;
  readonly text: string;
}

export interface RunStep {
  readonly toolCallId: string;
  readonly name: string;
  readonly arguments: unknown;
  readonly outcome: "succeeded" | "failed" | "unfinished";
  readonly leftToOwner?: true;
}

export interface RunStepWithResult extends RunStep {
  readonly result: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resultWords(content: unknown): string {
  return Array.isArray(content)
    ? content
        .flatMap((item) => {
          const words = record(item)["type"] === "text" ? record(item)["text"] : undefined;
          return typeof words === "string" ? [words] : [];
        })
        .join("\n")
        .trim()
    : "";
}

function resultExcerpt(content: unknown): string {
  const whole = resultWords(content);
  return whole.length <= RETAINED_RESULT_CHARACTERS
    ? whole
    : [
        whole.slice(
          0,
          RETAINED_RESULT_CHARACTERS - RETAINED_RESULT_END_CHARACTERS - LEFT_OUT.length,
        ),
        whole.slice(-RETAINED_RESULT_END_CHARACTERS),
      ].join(LEFT_OUT);
}

export function isOwnerTellCall(part: unknown): boolean {
  const call = record(part);
  return call["type"] === "toolCall" && call["name"] === OWNER_TELL_TOOL_NAME;
}

export function isQuietEndingCall(part: unknown): boolean {
  const call = record(part);
  return call["type"] === "toolCall" && QUIET_ENDINGS.has(call["name"]);
}

export const UNLISTED_TOOLS: ReadonlySet<unknown> = new Set([
  OWNER_TELL_TOOL_NAME,
  ...QUIET_ENDINGS,
]);

export function isUnlistedCall(part: unknown): boolean {
  const call = record(part);
  return call["type"] === "toolCall" && UNLISTED_TOOLS.has(call["name"]);
}

export function saidInMessage(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const skipped = content.some(isQuietEndingCall);
  const parts: string[] = [];
  let previousWasText = false;
  for (const item of content) {
    const part = record(item);
    const isText = part["type"] === "text";
    const said = isText
      ? skipped
        ? undefined
        : part["text"]
      : isOwnerTellCall(part)
        ? record(part["arguments"])["text"]
        : undefined;
    if (typeof said !== "string") {
      previousWasText = false;
      continue;
    }
    if (isText && previousWasText) parts.push(`${parts.pop() ?? ""}${said}`);
    else parts.push(said);
    previousWasText = isText;
  }
  return parts.filter((part) => part.trim()).join("\n\n");
}

function isMainThreadTellCall(part: unknown): boolean {
  const call = record(part);
  return call["type"] === "toolCall" && call["name"] === MAIN_THREAD_TELL_TOOL_NAME;
}

function passedOnInMessage(content: readonly unknown[]): string {
  return content
    .flatMap((part) => {
      const words = isMainThreadTellCall(part)
        ? record(record(part)["arguments"])["text"]
        : undefined;
      return typeof words === "string" && words.trim() ? [words] : [];
    })
    .join("\n\n");
}

export function toolsStartWork(names: readonly string[]): boolean {
  return !names.includes(OWNER_TELL_TOOL_NAME) && names.some((name) => !SILENT_TOOLS.has(name));
}

function goesOnToAStep(content: readonly unknown[]): boolean {
  const names = content.flatMap((part) => {
    const { type, name } = record(part);
    return type === "toolCall" && typeof name === "string" ? [name] : [];
  });
  return !names.includes(OWNER_TELL_TOOL_NAME) && names.some((name) => !TELLING_TOOLS.has(name));
}

function replyKey(timestamp: unknown, content: readonly unknown[]): string {
  const calls = content.flatMap((part) =>
    record(part)["type"] === "toolCall" ? [record(part)["id"]] : [],
  );
  return JSON.stringify([timestamp ?? null, calls.length > 0 ? calls : saidInMessage(content)]);
}

export function joinedWords(words: readonly SaidWords[]): string {
  return words.map(({ text }) => text).join("\n\n");
}

export class RunAccount {
  readonly #replies = new Map<
    string,
    { timestamp: unknown; text: string; passedOn: string; finished: boolean }
  >();
  readonly #calls = new Map<
    string,
    {
      name: string;
      arguments: unknown;
      reply: number;
      outcome?: RunStep["outcome"] | "held";
      leftToOwner?: boolean;
    }
  >();
  readonly #beforeSteps = new Map<string, SaidWords>();
  readonly #withdrawn = new Set<string>();
  readonly #results = new Map<string, string>();
  #reply = 0;
  #untold = false;
  #heldInReply: number | undefined;

  observe(value: unknown): void {
    const message = record(value);
    if (message["role"] === "assistant") this.#observeReply(message);
    else if (message["role"] === "toolResult") this.#observeResult(message);
  }

  get mustTellFirst(): boolean {
    return this.#untold && this.#heldInReply === undefined;
  }

  get heldStepDropped(): boolean {
    const last = [...this.#calls.values()].at(-1);
    return last?.outcome === "held";
  }

  get untold(): boolean {
    return this.#untold;
  }

  get saidBeforeSteps(): readonly SaidWords[] {
    return [...this.#beforeSteps.values()];
  }

  withdraw(words: SaidWords): void {
    for (const [key, said] of this.#beforeSteps) if (said === words) this.#withdrawn.add(key);
  }

  get answered(): readonly SaidWords[] {
    return this.#words(({ finished }) => finished);
  }

  get answeredAfterSteps(): readonly SaidWords[] {
    return [...this.#replies.entries()].flatMap(([key, { timestamp, text, finished }]) =>
      finished && text && !this.#beforeSteps.has(key) ? [{ timestamp, text }] : [],
    );
  }

  get said(): readonly SaidWords[] {
    const last = [...this.#replies.keys()].at(-1);
    return this.#words(({ finished }, key) => finished || key === last);
  }

  get reported(): readonly SaidWords[] {
    return [...this.#replies.values()].flatMap(({ timestamp, text, passedOn, finished }) =>
      finished
        ? [text, passedOn].flatMap((words) => (words ? [{ timestamp, text: words }] : []))
        : [],
    );
  }

  get steps(): readonly RunStep[] {
    return [...this.#calls.entries()].flatMap(([toolCallId, call]) =>
      SILENT_TOOLS.has(call.name) || call.outcome === "held"
        ? []
        : [
            {
              toolCallId,
              name: call.name,
              arguments: call.arguments,
              outcome: call.outcome ?? "unfinished",
              ...(call.leftToOwner ? { leftToOwner: true as const } : {}),
            },
          ],
    );
  }

  get stepsWithResults(): readonly RunStepWithResult[] {
    return this.steps.map((step) => ({
      ...step,
      result: this.#results.get(step.toolCallId) ?? "",
    }));
  }

  #words(
    keep: (reply: { readonly finished: boolean }, key: string) => boolean,
  ): readonly SaidWords[] {
    const kept = [...this.#replies.entries()].filter(
      ([key, reply]) => reply.text && keep(reply, key),
    );
    const lasting = kept.filter(([key]) => !this.#withdrawn.has(key));
    return (lasting.length > 0 ? lasting : kept).map(([, { timestamp, text }]) => ({
      timestamp,
      text,
    }));
  }

  #observeReply(message: Record<string, unknown>): void {
    const timestamp = message["timestamp"];
    const content = Array.isArray(message["content"]) ? message["content"] : [];
    const key = replyKey(timestamp, content);
    if (this.#replies.has(key)) return;
    const finished = FINISHED_REPLIES.has(message["stopReason"]);
    const text = saidInMessage(content);
    if (!finished && !text) return;
    this.#replies.set(key, { timestamp, text, passedOn: passedOnInMessage(content), finished });
    if (finished && text && goesOnToAStep(content)) this.#beforeSteps.set(key, { timestamp, text });
    this.#reply += 1;
    if (!finished) return;
    if (text || content.some(isMainThreadTellCall)) {
      this.#untold = false;
      this.#heldInReply = undefined;
    }
    for (const part of content) {
      const call = record(part);
      if (
        call["type"] === "toolCall" &&
        typeof call["id"] === "string" &&
        typeof call["name"] === "string"
      )
        this.#calls.set(call["id"], {
          name: call["name"],
          arguments: call["arguments"],
          reply: this.#reply,
        });
    }
  }

  #observeResult(message: Record<string, unknown>): void {
    const toolCallId = message["toolCallId"];
    if (typeof toolCallId !== "string") return;
    const known = this.#calls.get(toolCallId);
    if (known?.outcome !== undefined) return;
    const call = known ?? {
      name: typeof message["toolName"] === "string" ? message["toolName"] : "",
      arguments: undefined,
      reply: this.#reply,
    };
    const judged = toolResultOutcome({
      result: { details: message["details"] },
      isError: message["isError"],
    });
    if (judged.errorCode === RESULTS_NOT_TOLD) {
      this.#calls.set(toolCallId, { ...call, outcome: "held" });
      this.#heldInReply = call.reply;
      return;
    }
    this.#calls.set(toolCallId, {
      ...call,
      outcome: judged.outcome === "succeeded" ? "succeeded" : "failed",
      leftToOwner:
        call.name === DEVICE_ACTION_TOOL_NAME &&
        deviceActionLeftToOwner(resultWords(message["content"])),
    });
    this.#results.set(toolCallId, resultExcerpt(message["content"]));
    const handedBack =
      record(message["details"])["refused"] === true || HANDED_BACK_CODES.has(judged.errorCode);
    if (SILENT_TOOLS.has(call.name) || handedBack) return;
    this.#untold = true;
    if (this.#heldInReply !== undefined && call.reply > this.#heldInReply)
      this.#heldInReply = undefined;
  }
}

function shortened(value: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record(value)).flatMap(([name, item]) =>
      typeof item === "string" ? [[name, item.slice(0, RETAINED_ARGUMENT_CHARACTERS)]] : [],
    ),
  );
}

function kept(value: unknown): Record<string, unknown> {
  const message = record(value);
  if (message["role"] === "toolResult")
    return {
      role: message["role"],
      toolCallId: message["toolCallId"],
      toolName: message["toolName"],
      isError: message["isError"],
      details: message["details"],
      content: [{ type: "text", text: resultExcerpt(message["content"]) }],
    };
  return {
    role: message["role"],
    timestamp: message["timestamp"],
    stopReason: message["stopReason"],
    content: Array.isArray(message["content"])
      ? message["content"].flatMap((part) => {
          const type = record(part)["type"];
          if (type === "text" || isOwnerTellCall(part) || isMainThreadTellCall(part)) return [part];
          return type === "toolCall"
            ? [{ ...record(part), arguments: shortened(record(part)["arguments"]) }]
            : [];
        })
      : [],
  };
}

export interface RunAccountScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export class RunAccountReader {
  readonly #dependencies: RunAccountScope & {
    readonly trace: Pick<TraceStorePort, "readRun">;
    readonly payloads: Pick<PayloadStorePort, "get">;
    readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  };
  readonly #messages = new Map<
    RunId,
    { readonly sequence: number; readonly messages: readonly unknown[] }
  >();

  constructor(
    dependencies: RunAccountScope & {
      readonly trace: Pick<TraceStorePort, "readRun">;
      readonly payloads: Pick<PayloadStorePort, "get">;
      readonly protector: Pick<PayloadProtectorPort, "unprotect">;
    },
  ) {
    this.#dependencies = dependencies;
  }

  async read(runId: RunId): Promise<RunAccount> {
    const cached = this.#messages.get(runId);
    let sequence = cached?.sequence ?? 0;
    const messages = [...(cached?.messages ?? [])];
    for (;;) {
      const events = await this.#dependencies.trace.readRun(runId, sequence, READ_PAGE);
      for (const event of events) {
        sequence = Math.max(sequence, event.sequence);
        if (event.eventType !== "runtime.message" || !event.payloadRef) continue;
        const envelope = record(await this.#payload(event.payloadRef));
        if (
          envelope["phase"] !== "ended" ||
          envelope["unshown"] === true ||
          !["assistant", "toolResult"].includes(String(envelope["role"])) ||
          typeof envelope["payloadRef"] !== "string"
        )
          continue;
        messages.push(kept(redactObservation(await this.#payload(envelope["payloadRef"]))));
      }
      if (events.length < READ_PAGE) break;
    }
    this.#messages.delete(runId);
    this.#messages.set(runId, { sequence, messages });
    if (this.#messages.size > RETAINED_RUNS) {
      const oldest = this.#messages.keys().next().value;
      if (oldest !== undefined) this.#messages.delete(oldest);
    }
    const account = new RunAccount();
    for (const message of messages) account.observe(message);
    return account;
  }

  forget(runId: RunId): void {
    this.#messages.delete(runId);
  }

  async #payload(ref: string): Promise<unknown> {
    const { ownerId, agentId, payloads, protector } = this.#dependencies;
    const payload = await payloads.get(ref);
    if (
      !payload ||
      payload.contentType !== "application/json" ||
      !isModelVisible(storedClassification(payload.dataClassification))
    )
      return undefined;
    const bytes = await protector.unprotect({ ownerId, agentId, payload });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }
}
