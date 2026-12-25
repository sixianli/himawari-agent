import {
  type ModelEgressExchange,
  StreamingPlaceholderRestorer,
} from "@himawari-agent/application";

type Fields = Record<string, unknown>;

const ESCAPED_PLACEHOLDER = /\[[^[\]"]{1,64}#[a-z]{8}\]/gu;
const EVENT_BOUNDARY = /\r?\n\r?\n/u;

const fields = (value: unknown): Fields | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;

function restoreInsideJson(text: string, table: ReadonlyMap<string, string>): string {
  return text.replace(ESCAPED_PLACEHOLDER, (match) => {
    let placeholder = match;
    if (match.includes("\\"))
      try {
        placeholder = String(JSON.parse(`"${match}"`));
      } catch {
        return match;
      }
    const value = table.get(placeholder);
    return value === undefined ? match : JSON.stringify(value).slice(1, -1);
  });
}

function restoreTree(value: unknown, restore: (text: string) => string): unknown {
  if (typeof value === "string") return restore(value);
  if (Array.isArray(value)) return value.map((item) => restoreTree(item, restore));
  const record = fields(value);
  if (!record) return value;
  return Object.fromEntries(
    Object.entries(record).map(([name, item]) => [name, restoreTree(item, restore)]),
  );
}

export function restoreModelAnswer(text: string, exchange: ModelEgressExchange): string {
  if (exchange.table.size === 0) return text;
  let body: Fields | undefined;
  try {
    body = fields(JSON.parse(text));
  } catch {
    return exchange.restore(text);
  }
  if (!body) return text;
  const restore = (value: string) => exchange.restore(value);
  if (Array.isArray(body["content"]))
    body["content"] = body["content"].map((item) => {
      const block = fields(item);
      if (block?.["type"] === "text")
        return { ...block, text: restoreTree(block["text"], restore) };
      if (block?.["type"] === "tool_use")
        return { ...block, input: restoreTree(block["input"], restore) };
      return item;
    });
  for (const choice of Array.isArray(body["choices"]) ? body["choices"] : []) {
    const message = fields(fields(choice)?.["message"]);
    if (!message) continue;
    if (typeof message["content"] === "string") message["content"] = restore(message["content"]);
    for (const call of Array.isArray(message["tool_calls"]) ? message["tool_calls"] : []) {
      const target = fields(fields(call)?.["function"]);
      if (typeof target?.["arguments"] === "string")
        target["arguments"] = restoreInsideJson(target["arguments"], exchange.table);
    }
  }
  return JSON.stringify(body);
}

export class ProjectModelStreamRestorer {
  readonly #exchange: ModelEgressExchange;
  readonly #decoder = new TextDecoder();
  readonly #parts = new Map<string, StreamingPlaceholderRestorer>();
  #pending = "";

  constructor(exchange: ModelEgressExchange) {
    this.#exchange = exchange;
  }

  push(chunk: Uint8Array): string {
    this.#pending += this.#decoder.decode(chunk, { stream: true });
    let out = "";
    for (;;) {
      const boundary = EVENT_BOUNDARY.exec(this.#pending);
      if (!boundary) return out;
      const end = boundary.index + boundary[0].length;
      out += this.#event(this.#pending.slice(0, end));
      this.#pending = this.#pending.slice(end);
    }
  }

  finish(): string {
    const rest = this.#pending + this.#decoder.decode();
    this.#pending = "";
    return rest === "" ? "" : this.#event(rest);
  }

  #part(name: string, insideJson: boolean): StreamingPlaceholderRestorer {
    let part = this.#parts.get(name);
    if (!part) {
      part = insideJson
        ? new StreamingPlaceholderRestorer((text) => restoreInsideJson(text, this.#exchange.table))
        : this.#exchange.streamingRestorer();
      this.#parts.set(name, part);
    }
    return part;
  }

  #flush(name: string): string {
    const text = this.#parts.get(name)?.flush() ?? "";
    this.#parts.delete(name);
    return text;
  }

  #event(raw: string): string {
    const lines = raw.split(/\r?\n/u);
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    let body: Fields | undefined;
    try {
      body = fields(JSON.parse(data));
    } catch {
      return raw;
    }
    if (!body) return raw;
    if (Array.isArray(body["choices"])) return this.#choices(raw, body, body["choices"]);
    if (body["type"] === "content_block_delta") return this.#blockDelta(raw, body);
    if (body["type"] === "content_block_stop") return this.#blockStop(raw, body);
    return raw;
  }

  #blockDelta(raw: string, body: Fields): string {
    const delta = fields(body["delta"]);
    const field =
      delta?.["type"] === "text_delta"
        ? "text"
        : delta?.["type"] === "input_json_delta"
          ? "partial_json"
          : undefined;
    if (!delta || !field || typeof delta[field] !== "string") return raw;
    const text = this.#part(`${field}:${body["index"]}`, field === "partial_json").append(
      delta[field],
    );
    return named("content_block_delta", { ...body, delta: { ...delta, [field]: text } });
  }

  #blockStop(raw: string, body: Fields): string {
    let out = "";
    for (const [field, type] of [
      ["text", "text_delta"],
      ["partial_json", "input_json_delta"],
    ] as const) {
      const text = this.#flush(`${field}:${body["index"]}`);
      if (text !== "")
        out += named("content_block_delta", {
          type: "content_block_delta",
          index: body["index"],
          delta: { type, [field]: text },
        });
    }
    return out + raw;
  }

  #choices(raw: string, body: Fields, choices: readonly unknown[]): string {
    if (choices.length === 0) return raw;
    let held = "";
    const next = choices.map((item) => {
      const choice = fields(item);
      const delta = choice && this.#choiceDelta(choice);
      if (!choice || !delta) return item;
      if (choice["finish_reason"] === null || choice["finish_reason"] === undefined)
        return { ...choice, delta };
      const tail = this.#choiceTail(body, choice["index"], delta);
      held += tail;
      return { ...choice, delta: tail === "" ? delta : {} };
    });
    return `${held}data: ${JSON.stringify({ ...body, choices: next })}\n\n`;
  }

  #choiceDelta(choice: Fields): Fields | undefined {
    const delta = fields(choice["delta"]);
    if (!delta) return undefined;
    const restored: Fields = { ...delta };
    if (typeof delta["content"] === "string")
      restored["content"] = this.#part(`content:${choice["index"]}`, false).append(
        delta["content"],
      );
    if (Array.isArray(delta["tool_calls"]))
      restored["tool_calls"] = delta["tool_calls"].map((item) => {
        const call = fields(item);
        const target = fields(call?.["function"]);
        if (!call || !target || typeof target["arguments"] !== "string") return item;
        const text = this.#part(`tool:${choice["index"]}:${call["index"]}`, true).append(
          target["arguments"],
        );
        return { ...call, function: { ...target, arguments: text } };
      });
    return restored;
  }

  #choiceTail(body: Fields, index: unknown, delta: Fields): string {
    const tails: Fields[] = [];
    const content = this.#flush(`content:${index}`);
    if (content !== "") tails.push({ content });
    for (const name of [...this.#parts.keys()].filter((name) =>
      name.startsWith(`tool:${index}:`),
    )) {
      const text = this.#flush(name);
      if (text !== "")
        tails.push({
          tool_calls: [{ index: Number(name.split(":")[2]), function: { arguments: text } }],
        });
    }
    if (tails.length === 0) return "";
    const { usage: _usage, ...rest } = body;
    return [delta, ...tails]
      .map(
        (part) =>
          `data: ${JSON.stringify({ ...rest, choices: [{ index, delta: part, finish_reason: null }] })}\n\n`,
      )
      .join("");
  }
}

function named(event: string, body: Fields): string {
  return `event: ${event}\ndata: ${JSON.stringify(body)}\n\n`;
}
