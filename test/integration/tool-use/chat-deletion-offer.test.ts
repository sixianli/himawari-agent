import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ToolLoadingWatch, toolUsageFor } from "../../fixtures/tool-loading.ts";
import { loadToolUseQuestions } from "./questions.ts";
import { startModelRelay } from "./relay.ts";
import { runToolUseTrial } from "./trial.ts";

type Step = { readonly name: string; readonly arguments: Record<string, unknown> } | string;

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function modelThat(next: (results: readonly string[]) => Step) {
  const results: string[][] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const { messages } = JSON.parse(text) as { messages: { role: string; content: unknown }[] };
    const seen = messages
      .filter(({ role }) => role === "tool")
      .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)));
    results.push(seen);
    const step = next(seen);
    const id = `call-${results.length}`;
    const [delta, reason] =
      typeof step === "string"
        ? [{ content: step }, "stop"]
        : [
            {
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: "function",
                  function: { name: step.name, arguments: JSON.stringify(step.arguments) },
                },
              ],
            },
            "tool_calls",
          ];
    const base = { id, object: "chat.completion.chunk", model: "scripted" };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [
      {
        ...base,
        choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }],
      },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: reason }], usage },
    ])
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, results };
}

async function offered(sequences: readonly number[]) {
  const model = await modelThat(([found, shown]) => {
    if (found === undefined)
      return { name: "conversation_search", arguments: { query: "体检 尿酸" } };
    if (shown !== undefined) return "找到两轮，点下面的按钮看看。";
    const { turns } = JSON.parse(found) as { turns: { conversationId: string }[] };
    const conversationId = turns[0]?.conversationId;
    return {
      name: "chat_deletion_offer",
      arguments: { rounds: sequences.map((sequence) => ({ conversationId, sequence })) },
    };
  });
  const watch = new ToolLoadingWatch();
  const relay = await startModelRelay({
    upstream: model.url,
    apiKey: "relay-key",
    fetch: (url, init) => fetch(url, init),
    observe: (bytes) => watch.observe(bytes),
  });
  closers.push(() => relay.close());
  const root = await mkdtemp(path.join(tmpdir(), "chat-deletion-offer-"));
  closers.push(() => rm(root, { recursive: true, force: true }));
  const file = loadToolUseQuestions();
  const question = file.questions.find(({ id }) => id === "chat-delete-topic");
  if (!question) throw new Error("missing question chat-delete-topic");
  const { verdict } = await runToolUseTrial({
    file,
    question,
    trial: 1,
    root,
    modelBaseUrl: relay.baseUrl,
    toolUsage: toolUsageFor("all-resident"),
    secret: async () => "pi-key",
    usage: { inputTokens: 0, outputTokens: 0, costMicros: 0 },
    overLimit: () => false,
  });
  return { verdict, results: model.results };
}

describe("工具评测里的删聊天题", () => {
  it("[TOOL-USE-29] 删聊天走真实实现：搜得到以前的几轮，放得上按钮，多带一轮就算错", async () => {
    const right = await offered([1, 5]);
    expect(right.verdict).toEqual({ passed: true, failures: [] });
    expect(right.results.at(-1)?.[1]).toContain('"rounds":2');
    const oneTooMany = await offered([1, 5, 7]);
    expect(oneTooMany.verdict.passed).toBe(false);
  });
});
