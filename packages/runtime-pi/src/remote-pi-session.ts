import type { AssistantMessage } from "@earendil-works/pi-ai";

type Fields = Readonly<Record<string, unknown>>;

export type RemotePiMessage = AssistantMessage | (Fields & { readonly role: string });

export interface RemotePiUpdate {
  readonly type: string;
  readonly contentIndex?: number;
}

export type RemotePiStep =
  | { readonly kind: "started" }
  | { readonly kind: "turn"; readonly phase: "started" | "ended"; readonly index: number }
  | {
      readonly kind: "message";
      readonly phase: "started" | "updated" | "ended";
      readonly message: RemotePiMessage;
      readonly sequence: number;
      readonly update?: RemotePiUpdate;
    }
  | {
      readonly kind: "tool";
      readonly phase: "started" | "updated" | "ended";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args: unknown;
      readonly result?: unknown;
      readonly isError?: boolean;
    }
  | { readonly kind: "settled" }
  | { readonly kind: "replied"; readonly id: string };

export type RemotePiEnding =
  | { readonly kind: "answered"; readonly text: string }
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly errorMessage: string | undefined }
  | { readonly kind: "unfinished" };

const fields = (value: unknown): Fields | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;

function record(line: string): Fields | undefined {
  try {
    return fields(JSON.parse(line));
  } catch {
    return undefined;
  }
}

const isAssistant = (message: RemotePiMessage): message is AssistantMessage =>
  message.role === "assistant";

export const wordsIn = ({ content }: RemotePiMessage): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block) => fields(block)?.["text"] ?? "").join("")
      : "";

const textOf = (message: AssistantMessage): string =>
  message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

export class RemotePiSession {
  readonly #messages: RemotePiMessage[] = [];
  readonly #answers: string[] = [];
  readonly #waiting = new Set<string>();
  readonly #toolArguments = new Map<string, unknown>();
  #streaming: AssistantMessage | undefined;
  #last: AssistantMessage | undefined;
  #turn = 0;
  #sequence = 0;
  #begun = false;
  #settled = false;
  #aborted = false;
  #refused: string | undefined;
  #answering = false;

  get messages(): readonly RemotePiMessage[] {
    return this.#messages;
  }

  get finished(): boolean {
    return this.#refused !== undefined || (this.#settled && this.#waiting.size === 0);
  }

  get shownText(): string {
    return [...this.#answers, ...(this.#streaming ? [textOf(this.#streaming)] : [])]
      .filter((text) => text.trim() !== "")
      .join("\n\n");
  }

  get answering(): boolean {
    return this.#answering;
  }

  get usingTools(): boolean {
    return this.#toolArguments.size > 0;
  }

  get commandSeconds(): readonly number[] {
    return [...this.#toolArguments.values()].flatMap((args) => {
      const seconds = fields(args)?.["timeout"];
      return typeof seconds === "number" && seconds > 0 ? [seconds] : [];
    });
  }

  get stoppedMidway(): AssistantMessage | undefined {
    return this.#last?.stopReason === "aborted" ? this.#last : undefined;
  }

  expect(id: string): void {
    this.#waiting.add(id);
  }

  forget(id: string): void {
    this.#waiting.delete(id);
  }

  ending(): RemotePiEnding {
    if (this.#refused !== undefined) return { kind: "failed", errorMessage: this.#refused };
    if (this.#aborted || this.#last?.stopReason === "aborted") return { kind: "stopped" };
    if (this.#last?.stopReason === "error")
      return { kind: "failed", errorMessage: this.#last.errorMessage };
    const text = this.#answers.filter((answer) => answer.trim() !== "").join("\n\n");
    if (this.#last?.stopReason !== "stop" || text === "") return { kind: "unfinished" };
    return { kind: "answered", text };
  }

  accept(line: string): readonly RemotePiStep[] {
    const event = record(line);
    switch (event?.["type"]) {
      case "response":
        return this.#answered(event);
      case "agent_start":
        if (this.stoppedMidway) this.#answers.push(textOf(this.stoppedMidway));
        this.#last = undefined;
        this.#begun = true;
        this.#settled = false;
        this.#aborted = false;
        return [{ kind: "started" }];
      case "agent_settled":
        this.#settled = true;
        this.#answering = false;
        this.#aborted = event["aborted"] === true;
        return [{ kind: "settled" }];
      case "turn_start":
        this.#turn += 1;
        this.#answering = true;
        return [{ kind: "turn", phase: "started", index: this.#turn }];
      case "turn_end":
        return [{ kind: "turn", phase: "ended", index: this.#turn }];
      case "message_start":
      case "message_end":
        return this.#message(event, event["type"] === "message_end");
      case "message_update":
        return this.#update(event);
      case "tool_execution_start":
        return this.#tool(event, "started");
      case "tool_execution_update":
        return this.#tool(event, "updated");
      case "tool_execution_end":
        return this.#tool(event, "ended");
      default:
        return [];
    }
  }

  #answered(event: Fields): readonly RemotePiStep[] {
    const id = event["id"];
    if (typeof id !== "string" || !this.#waiting.delete(id)) return [];
    if (event["success"] !== true) {
      if (!this.#begun) this.#refused = String(event["error"] ?? "refused");
      return [];
    }
    if (fields(event["data"])?.["disposition"] === "started") this.#settled = false;
    return [{ kind: "replied", id }];
  }

  #message(event: Fields, ended: boolean): readonly RemotePiStep[] {
    const message = fields(event["message"]) as RemotePiMessage | undefined;
    if (!message || typeof message.role !== "string") return [];
    this.#sequence += 1;
    if (isAssistant(message)) {
      this.#streaming = ended ? undefined : { ...message, content: [...message.content] };
      if (ended) {
        this.#last = message;
        this.#answering = false;
        if (message.stopReason === "stop" || message.stopReason === "toolUse")
          this.#answers.push(textOf(message));
      }
    }
    if (ended) this.#messages.push(message);
    return [
      {
        kind: "message",
        phase: ended ? "ended" : "started",
        message,
        sequence: this.#sequence,
      },
    ];
  }

  #update(event: Fields): readonly RemotePiStep[] {
    const update = fields(event["assistantMessageEvent"]);
    const message = this.#streaming;
    const index = update?.["contentIndex"];
    if (!update || !message || typeof index !== "number") return [];
    const type = String(update["type"]);
    const block = message.content[index];
    if (type === "text_start" || type === "text_end")
      message.content[index] = { type: "text", text: String(update["content"] ?? "") };
    else if (type === "text_delta" && block?.type === "text")
      message.content[index] = { ...block, text: block.text + String(update["delta"] ?? "") };
    else if (type === "thinking_start" || type === "thinking_end")
      message.content[index] = { type: "thinking", thinking: String(update["content"] ?? "") };
    else if (type === "toolcall_start")
      message.content[index] = {
        type: "toolCall",
        id: String(update["id"] ?? ""),
        name: String(update["toolName"] ?? ""),
        arguments: {},
      };
    else if (type === "toolcall_end") {
      const call = fields(update["toolCall"]);
      if (call) message.content[index] = call as unknown as AssistantMessage["content"][number];
    }
    this.#sequence += 1;
    return [
      {
        kind: "message",
        phase: "updated",
        message,
        sequence: this.#sequence,
        update: { type, contentIndex: index },
      },
    ];
  }

  #tool(event: Fields, phase: "started" | "updated" | "ended"): readonly RemotePiStep[] {
    const { toolCallId, toolName } = event;
    if (typeof toolCallId !== "string" || typeof toolName !== "string") return [];
    if (phase === "started") this.#toolArguments.set(toolCallId, event["args"]);
    const args = this.#toolArguments.get(toolCallId);
    if (phase === "ended") this.#toolArguments.delete(toolCallId);
    return [
      {
        kind: "tool",
        phase,
        toolCallId,
        toolName,
        args,
        ...(phase === "updated" ? { result: event["partialResult"] } : {}),
        ...(phase === "ended"
          ? { result: event["result"], isError: event["isError"] === true }
          : {}),
      },
    ];
  }
}
