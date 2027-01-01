import { PROJECT_TOOL_NAME, toolUsesIn } from "./project-talk-score.mjs";

const ANSWER_OPTIONS_TOOL_NAME = "reply_options_create";

type Fields = Readonly<Record<string, unknown>>;

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => textOf((part as Fields)["text"])).join("")
      : "";

function reachedOwnerBy(name: string, args: Fields): string | undefined {
  if (name === ANSWER_OPTIONS_TOOL_NAME) return "offered";
  if (name !== PROJECT_TOOL_NAME) return undefined;
  if (args["action"] === "choices") return "shown_under_your_answer";
  return args["action"] === "say" && args["kind"] === "ask" ? "said" : undefined;
}

function confirms(result: string, reached: string): boolean {
  try {
    return (JSON.parse(result) as Fields)[reached] === true;
  } catch {
    return true;
  }
}

function resultsIn(request: unknown): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const keep = (id: unknown, content: unknown) => found.set(String(id), textOf(content));
  for (const message of ((request as Fields)["messages"] ?? []) as readonly Fields[]) {
    if (message["role"] === "tool") keep(message["tool_call_id"], message["content"]);
    if (message["role"] !== "user" || !Array.isArray(message["content"])) continue;
    for (const block of message["content"] as readonly Fields[])
      if (block["type"] === "tool_result") keep(block["tool_use_id"], block["content"]);
  }
  return found;
}

export class OwnerWhoAnswers {
  readonly #answer: string;
  readonly #heard = new Set<string>();
  #asked = false;

  constructor(answer: string) {
    this.#answer = answer;
  }

  hears(request: unknown): void {
    const results = resultsIn(request);
    for (const { id, name, args } of toolUsesIn(request)) {
      const reached = reachedOwnerBy(name, args);
      const result = results.get(id);
      if (reached === undefined || result === undefined || this.#heard.has(id)) continue;
      if (!confirms(result, reached)) continue;
      this.#heard.add(id);
      this.#asked = true;
    }
  }

  next(): string | undefined {
    if (!this.#asked) return undefined;
    this.#asked = false;
    return this.#answer;
  }
}
