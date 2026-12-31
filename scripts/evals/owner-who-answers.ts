import { PROJECT_TOOL_NAME, toolUsesIn } from "./project-talk-score.mjs";

export interface OwnerAnswers {
  readonly money: string;
  readonly other: string;
}

const REACHED_OWNER = { say: "said", choices: "shown_under_your_answer" } as const;

type Fields = Readonly<Record<string, unknown>>;

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => textOf((part as Fields)["text"])).join("")
      : "";

function resultsIn(request: unknown): ReadonlyMap<string, Fields> {
  const found = new Map<string, Fields>();
  const keep = (id: unknown, content: unknown) => {
    try {
      found.set(String(id), JSON.parse(textOf(content)) as Fields);
    } catch {
      return;
    }
  };
  for (const message of ((request as Fields)["messages"] ?? []) as readonly Fields[]) {
    if (message["role"] === "tool") keep(message["tool_call_id"], message["content"]);
    if (message["role"] !== "user" || !Array.isArray(message["content"])) continue;
    for (const block of message["content"] as readonly Fields[])
      if (block["type"] === "tool_result") keep(block["tool_use_id"], block["content"]);
  }
  return found;
}

export class OwnerWhoAnswers {
  readonly #answers: OwnerAnswers;
  readonly #heard = new Set<string>();
  readonly #due: string[] = [];

  constructor(answers: OwnerAnswers) {
    this.#answers = answers;
  }

  hears(request: unknown): void {
    const results = resultsIn(request);
    for (const { id, name, args } of toolUsesIn(request)) {
      if (name !== PROJECT_TOOL_NAME || this.#heard.has(id)) continue;
      const action = args["action"];
      const asks = action === "choices" || (action === "say" && args["kind"] === "ask");
      if (!asks || results.get(id)?.[REACHED_OWNER[action]] !== true) continue;
      this.#heard.add(id);
      this.#due.push(args["budget"] === undefined ? this.#answers.other : this.#answers.money);
    }
  }

  next(): string | undefined {
    return this.#due.shift();
  }
}
