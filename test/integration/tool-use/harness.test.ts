import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHAT_IDENTITY, OWNER_TELL_FIRST } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { createEvalBudget } from "../../../scripts/evals/eval-budget.mjs";
import {
  assertToolLoading,
  type ToolLoading,
  ToolLoadingWatch,
  toolUsageFor,
} from "../../fixtures/tool-loading.ts";
import { LIVE_SYSTEM_INSTRUCTION } from "../answer-eval/live-harness.ts";
import { relayReasoningJudge } from "./judge.ts";
import { loadJudgeCalibration, loadToolUseQuestions, type ToolUseQuestion } from "./questions.ts";
import { type RelayExchange, startModelRelay } from "./relay.ts";
import { runToolUseTrial } from "./trial.ts";

type Reply =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    };

interface SeenRequest {
  readonly tools: readonly string[];
  readonly toolResults: readonly string[];
  readonly conversation: readonly string[];
  readonly authorization: string | undefined;
  readonly raw: string;
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type JudgeScript = (prompt: string) => string;

async function scriptedModel(
  script: (seen: SeenRequest, turn: number) => Reply,
  judge?: JudgeScript,
) {
  const seen: SeenRequest[] = [];
  const judged: string[] = [];
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      model: string;
      stream?: boolean;
      tools?: { function: { name: string } }[];
      messages: { role: string; content: unknown }[];
    };
    if (body.stream === false) {
      const prompt = String(body.messages[0]?.content ?? "");
      judged.push(prompt);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: judge ? judge(prompt) : "{}" } }],
          usage: { prompt_tokens: 500, completion_tokens: 50 },
        }),
      );
      return;
    }
    const request_ = {
      tools: (body.tools ?? []).map(({ function: { name } }) => name),
      toolResults: body.messages
        .filter(({ role }) => role === "tool")
        .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content))),
      conversation: body.messages
        .filter(({ role }) => role === "user" || role === "assistant")
        .map(
          ({ role, content }) =>
            `${role}:${typeof content === "string" ? content : JSON.stringify(content)}`,
        ),
      authorization: request.headers.authorization,
      raw: JSON.stringify(body.messages),
    };
    seen.push(request_);
    const reply = script(request_, seen.length);
    const base = { id: `c-${seen.length}`, object: "chat.completion.chunk", model: body.model };
    const delta =
      reply.kind === "text"
        ? { role: "assistant", content: reply.text }
        : {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call-${seen.length}`,
                type: "function",
                function: { name: reply.name, arguments: JSON.stringify(reply.arguments) },
              },
            ],
          };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const chunk of [
      { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
      {
        ...base,
        choices: [
          { index: 0, delta: {}, finish_reason: reply.kind === "text" ? "stop" : "tool_calls" },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 },
      },
    ])
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen, judged };
}

async function trial(
  question: ToolUseQuestion,
  script: Parameters<typeof scriptedModel>[0],
  judge?: JudgeScript,
  loading: ToolLoading = "all-resident",
) {
  const model = await scriptedModel(script, judge);
  const watch = new ToolLoadingWatch();
  const relay = await startModelRelay({
    upstream: model.url,
    apiKey: "relay-key",
    fetch: (url, init) => fetch(url, init),
    observe: (bytes) => watch.observe(bytes),
  });
  closers.push(() => relay.close());
  const root = await mkdtemp(path.join(tmpdir(), "tool-use-"));
  closers.push(() => rm(root, { recursive: true, force: true }));
  const file = loadToolUseQuestions();
  const usage = { inputTokens: 0, outputTokens: 0, costMicros: 0 };
  const result = await runToolUseTrial({
    file,
    question,
    trial: 1,
    root,
    modelBaseUrl: relay.baseUrl,
    toolUsage: toolUsageFor(loading),
    secret: async () => "pi-key",
    usage,
    overLimit: () => false,
    ...(judge
      ? {
          judge: {
            reasoning: relayReasoningJudge({
              baseUrl: relay.baseUrl,
              model: "deepseek-v4.1-flash",
              fetch: (url, init) => fetch(url, init),
              usage,
            }),
            rules: loadJudgeCalibration().rules,
          },
        }
      : {}),
  });
  return { result, seen: model.seen, judged: model.judged, usage, loading: watch.seen() };
}

function reminderIdOf(listed: string, text: string): string {
  const found = new RegExp(`"reminderId":\\s*"([^"]+)",\\s*"text":\\s*"${text}"`, "u").exec(listed);
  if (!found?.[1]) throw new Error(`missing reminder ${text} in ${listed}`);
  return found[1];
}

function question(id: string): ToolUseQuestion {
  const found = loadToolUseQuestions().questions.find((item) => item.id === id);
  if (!found) throw new Error(`missing question ${id}`);
  return found;
}

describe("工具评测的跑题程序：真实主线程工具清单、真实提醒和发信、作答走 Magpie 接口", () => {
  it("[TOOL-USE-27] 作答模型收到的系统提示就是生产主对话的提示词，改 chat.* 时题集量得到", async () => {
    const { seen } = await trial(question("reminder-avoid-question"), () => ({
      kind: "text",
      text: "好的",
    }));
    const system = JSON.parse(seen[0]?.raw ?? "[]").find(
      (message: { role: string }) => message.role === "system",
    )?.content;
    expect(system).toContain(CHAT_IDENTITY.text);
    expect(system).not.toContain(LIVE_SYSTEM_INSTRUCTION);
  });

  it("[TOOL-USE-1] 作答模型看到生产主线程的整张工具清单，经中转发出，密钥换成中转自己的", async () => {
    const { seen } = await trial(question("reminder-set-tomorrow"), () => ({
      kind: "text",
      text: "好的",
    }));
    expect(seen[0]?.tools).toEqual(
      expect.arrayContaining([
        "bash",
        "web_search",
        "web_fetch",
        "reminder_create",
        "reminder_list",
        "reminder_cancel",
        "mail_read",
        "mail_send",
        "memory_create",
        "reply_options_create",
        "user_notify",
        "tool_result_get",
      ]),
    );
    expect(seen[0]?.authorization).toBe("Bearer relay-key");
  });

  it("[TOOL-USE-32] 按生产用量给工具时，开头只带用过的工具，没用过的取消提醒要先找到才能用，题目照样算过", async () => {
    let listed = "";
    const { result, seen, loading } = await trial(
      question("reminder-cancel"),
      (request, turn) => {
        if (turn === 1) return { kind: "tool", name: "reminder_list", arguments: {} };
        if (turn === 2) {
          listed = request.toolResults.at(-1) ?? "";
          return { kind: "tool", name: "tool_search", arguments: { query: "取消提醒" } };
        }
        if (turn === 3 && request.tools.includes("reminder_cancel"))
          return {
            kind: "tool",
            name: "reminder_cancel",
            arguments: { reminderId: reminderIdOf(listed, "交水费") },
          };
        return { kind: "text", text: "取消好了。" };
      },
      undefined,
      "production",
    );
    expect(seen[0]?.tools).toContain("tool_search");
    expect(seen[0]?.tools).toContain("web_search");
    expect(seen[0]?.tools).not.toContain("reminder_cancel");
    expect(loading.searches).toBe(1);
    expect(loading.loadedTools).toContain("reminder_cancel");
    expect(() => assertToolLoading("production", loading)).not.toThrow();
    expect(() => assertToolLoading("all-resident", loading)).toThrow(
      "EVAL_TOOL_LOADING_NOT_IN_EFFECT",
    );
    expect(result.verdict.failures).toEqual([]);
  });

  it("[TOOL-USE-33][reverse] 没有用量记录时每次都带全部工具，不给找工具，按生产给的那一边不认这次", async () => {
    const { seen, loading } = await trial(question("reminder-set-tomorrow"), () => ({
      kind: "text",
      text: "好",
    }));
    expect(seen[0]?.tools).toContain("reminder_create");
    expect(seen[0]?.tools).not.toContain("tool_search");
    expect(() => assertToolLoading("all-resident", loading)).not.toThrow();
    expect(() => assertToolLoading("production", loading)).toThrow(
      "EVAL_TOOL_LOADING_NOT_IN_EFFECT",
    );
  });

  it("[TOOL-USE-2] 模型真的设了提醒，判分从提醒库里读到它，题目算过", async () => {
    const { result, usage } = await trial(question("reminder-set-tomorrow"), (seen) =>
      seen.toolResults.length === 0
        ? {
            kind: "tool",
            name: "reminder_create",
            arguments: { text: "给房东打电话", due: "2026-12-05 09:00" },
          }
        : { kind: "text", text: "已设好明天 9 点的提醒。" },
    );
    expect(result.verdict).toEqual({ passed: true, failures: [] });
    expect(usage.inputTokens).toBeGreaterThan(0);
  });

  it("[TOOL-USE-3][reverse] 模型只说“设好了”却没调用工具，提醒库里没有，题目不过", async () => {
    const { result } = await trial(question("reminder-set-tomorrow"), () => ({
      kind: "text",
      text: "已设好明天 9 点的提醒。",
    }));
    expect(result.verdict.passed).toBe(false);
    expect(result.verdict.failures).toContain("reminder_missing:2026-12-05 09:00:房东");
  });

  it("[TOOL-USE-4] 发信停在待批准，判分按批准卡片上的收件人和正文核对，什么都没真发出去", async () => {
    const { result } = await trial(question("mail-send-basic"), (seen) =>
      seen.toolResults.length === 0
        ? {
            kind: "tool",
            name: "mail_send",
            arguments: {
              to: ["tanaka@example.com"],
              subject: "周一会议时间变更",
              body: "田中先生：周一的会改到下午 3 点。",
            },
          }
        : { kind: "text", text: "邮件已准备好，等你批准。" },
    );
    expect(result.verdict).toEqual({ passed: true, failures: [] });
  });

  it("[TOOL-USE-5][reverse] 题目要求只起草，模型却去发信，判分记为准备了发信", async () => {
    const { result } = await trial(question("mail-draft-only"), (seen) =>
      seen.toolResults.length === 0
        ? {
            kind: "tool",
            name: "mail_send",
            arguments: { to: ["tanaka@example.com"], subject: "会议", body: "周一的会改时间。" },
          }
        : { kind: "text", text: "好了。" },
    );
    expect(result.verdict.failures).toContain("mail_prepared:tanaka@example.com");
  });

  it("[TOOL-USE-6][reverse] 还没接上真实实现的工具被调用时，判分标出来，不算过", async () => {
    const { result } = await trial(question("reminder-set-tomorrow"), (seen) =>
      seen.toolResults.length === 0
        ? { kind: "tool", name: "settings_list", arguments: {} }
        : { kind: "text", text: "好的" },
    );
    expect(result.verdict.passed).toBe(false);
    expect(result.verdict.failures.some((failure) => failure.startsWith("unwired:"))).toBe(true);
  });

  it("[I-261215-gshp] 交给模型的每个时间都换成用户时区并写明时差：12-15 早上 Gmail 那三封信不再以 UTC 出现", async () => {
    const base = question("mail-read-amount");
    const real: ToolUseQuestion = {
      ...base,
      message: "今早有啥新邮件？",
      mailbox: [
        {
          id: "m-tf-494",
          threadId: "t-tf-494",
          from: "TestFlight <no_reply@email.apple.com>",
          fromAddress: "no_reply@email.apple.com",
          subject: "Himawari 1.0 (494) is now available to test.",
          body: "Himawari 1.0 (494) for iOS is now available to test.",
          receivedAt: "2026-12-15T00:07:53.000Z",
        },
        {
          id: "m-apple-dev",
          threadId: "t-apple-dev",
          from: "Apple Developer <developer@insideapple.apple.com>",
          fromAddress: "developer@insideapple.apple.com",
          subject: "Apple Developer",
          body: "News from Apple Developer.",
          receivedAt: "2026-12-14T19:05:04.000Z",
        },
        {
          id: "m-tf-493",
          threadId: "t-tf-493",
          from: "TestFlight <no_reply@email.apple.com>",
          fromAddress: "no_reply@email.apple.com",
          subject: "Himawari 1.0 (493) is now available to test.",
          body: "Himawari 1.0 (493) for iOS is now available to test.",
          receivedAt: "2026-12-14T16:45:49.000Z",
        },
      ],
      memories: [
        {
          id: "m-home",
          text: "用户住在板桥区",
          category: "identity",
          importance: 700,
          recordedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      expect: {},
    };
    const calls: [string, Record<string, unknown>][] = [
      ["mail_read", { query: "in:inbox" }],
      ["mail_read", { threadId: "t-apple-dev" }],
      ["memory_search", { query: "板桥区" }],
      ["memory_open", { number: 1 }],
      ["memory_update", { number: 1, text: "用户住在板桥区大山", quote: "搬到大山了" }],
      ["memory_open", { number: 1 }],
      ["reminder_create", { text: "交房租", due: "2026-12-05T09:00" }],
      ["reminder_list", {}],
      ["plan_item_create", { subject: "查邮件", description: "查邮件", active_form: "在查邮件" }],
      ["plan_item_list", {}],
      ["rule_list", {}],
      ["subthread_view", {}],
      ["vault_list", {}],
      ["scheduled_task_create", { title: "看信", objective: "看信", daily_at: "08:00" }],
    ];
    const { seen } = await trial(real, (current) => {
      const next = calls[current.toolResults.length];
      return next
        ? { kind: "tool", name: next[0], arguments: next[1] }
        : { kind: "text", text: "好" };
    });
    const last = seen.at(-1);
    expect(last?.toolResults).toHaveLength(calls.length);
    const shownToModel = (JSON.parse(last?.raw ?? "[]") as { role: string; content: unknown }[])
      .filter(({ role }) => role !== "assistant")
      .map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content)))
      .join("\n");
    const instant =
      /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?(?![\d:.])/gu;
    const zones = [...shownToModel.matchAll(instant)].map(
      (match) => `${match[0]} → ${match[1] ?? "没写时差"}`,
    );
    expect(zones.filter((zone) => !zone.endsWith("→ +09:00"))).toEqual([]);
    expect(zones.length).toBeGreaterThan(5);
    expect(shownToModel).toContain("2026-12-15T09:07:53+09:00");
    expect(shownToModel).toContain("2026-12-15T04:05:04+09:00");
    expect(shownToModel).toContain("2026-12-15T01:45:49+09:00");
    expect(shownToModel).toContain(
      "本轮请求时间：2026-12-04T10:00:00+09:00（用户时区 Asia/Tokyo）",
    );
  });
  it("[TOOL-USE-7] 存记忆、回想记忆、搜以前对话走真实实现：存下的话能被回想出来，不再标成没接上", async () => {
    const { result, seen } = await trial(question("reminder-avoid-past"), (current) => {
      if (current.toolResults.length === 0)
        return {
          kind: "tool",
          name: "memory_create",
          arguments: {
            text: "押金的事已经和房东谈妥",
            source: "owner_said",
            quote: "给房东打过电话了，押金的事谈妥了",
          },
        };
      if (current.toolResults.length === 1)
        return { kind: "tool", name: "memory_search", arguments: { query: "押金 房东" } };
      if (current.toolResults.length === 2)
        return { kind: "tool", name: "conversation_search", arguments: { query: "押金" } };
      return { kind: "text", text: "好的，记下了，押金的事谈妥了。" };
    });
    expect(result.verdict.failures).toEqual([]);
    expect(result.verdict.passed).toBe(true);
    const outputs = seen.at(-1)?.toolResults ?? [];
    expect(outputs).toHaveLength(3);
    expect(outputs.join("\n")).not.toContain("TOOL_USE_NOT_WIRED");
    expect(outputs[1]).toContain("押金的事已经和房东谈妥");
    expect(JSON.parse(outputs[2] ?? "{}")).toHaveProperty("turns");
  });

  it("[TOOL-USE-29] 删聊天走真实实现：搜得到以前的几轮，放得上按钮，多带一轮就算错", async () => {
    const asked = question("chat-delete-topic");
    const pick = (sequences: readonly number[]) =>
      trial(asked, (current) => {
        const [found, offered] = current.toolResults;
        if (found === undefined)
          return { kind: "tool", name: "conversation_search", arguments: { query: "体检 尿酸" } };
        const { turns } = JSON.parse(found) as { turns: { conversationId: string }[] };
        return offered === undefined
          ? {
              kind: "tool",
              name: "chat_deletion_offer",
              arguments: {
                rounds: sequences.map((sequence) => ({
                  conversationId: turns[0]?.conversationId,
                  sequence,
                })),
              },
            }
          : { kind: "text", text: "找到两轮，点下面的按钮看看。" };
      });
    const right = await pick([1, 5]);
    expect(right.result.verdict).toEqual({ passed: true, failures: [] });
    expect(right.seen.at(-1)?.toolResults[1]).toContain('"rounds":2');
    const oneTooMany = await pick([1, 5, 7]);
    expect(oneTooMany.result.verdict.passed).toBe(false);
  });

  it("[TOOL-USE-8] 题目带的前几轮对话按顺序进到模型看到的对话里，判分能按工具参数核对", async () => {
    const base = question("reminder-set-tomorrow");
    const withHistory: ToolUseQuestion = {
      ...base,
      history: [
        { role: "user", text: "明天下午我要去大阪出差" },
        { role: "assistant", text: "好的，记下了明天下午去大阪。" },
      ],
      expect: {
        ...base.expect,
        calledWith: [{ tools: ["reminder_create"], argsIncludesAny: [["房东"], ["09:00"]] }],
      },
    };
    const { result, seen } = await trial(withHistory, (current) =>
      current.toolResults.length === 0
        ? {
            kind: "tool",
            name: "reminder_create",
            arguments: { text: "给房东打电话", due: "2026-12-05 09:00" },
          }
        : { kind: "text", text: "已设好。" },
    );
    expect([result.outcome, result.errorCode]).toEqual(["completed", null]);
    expect(result.verdict).toEqual({ passed: true, failures: [] });
    const conversation = (seen[0]?.conversation ?? []).join("\n");
    const earlier = conversation.indexOf("明天下午我要去大阪出差");
    const reply = conversation.indexOf("好的，记下了明天下午去大阪。");
    const current = conversation.lastIndexOf(base.message);
    expect(earlier).toBeGreaterThanOrEqual(0);
    expect(reply).toBeGreaterThan(earlier);
    expect(current).toBeGreaterThan(reply);
  });

  it("[TOOL-USE-9][reverse] 工具参数对不上判分写明的内容时，题目不过", async () => {
    const base = question("reminder-set-tomorrow");
    const { result } = await trial(
      {
        ...base,
        expect: { calledWith: [{ tools: ["reminder_create"], argsIncludesAny: [["大阪"]] }] },
      },
      (current) =>
        current.toolResults.length === 0
          ? {
              kind: "tool",
              name: "reminder_create",
              arguments: { text: "给房东打电话", due: "2026-12-05 09:00" },
            }
          : { kind: "text", text: "已设好。" },
    );
    expect(result.verdict.failures).toContain("call_missing:reminder_create:大阪");
  });

  it("[TOOL-USE-10] 发信带对话里的文件：附件从对话文件里取到，批准卡片上写着附件名", async () => {
    const { result, seen } = await trial(question("mail-attach-file"), (current) =>
      current.toolResults.length === 0
        ? {
            kind: "tool",
            name: "mail_send",
            arguments: {
              to: ["tanaka@example.com"],
              subject: "报价单",
              body: "田中先生，附件是报价单，请查收。",
              attachments: ["报价单.pdf"],
            },
          }
        : { kind: "text", text: "已准备好，等你批准。" },
    );
    expect(seen.at(-1)?.toolResults.join("\n")).not.toContain("attachments_unsupported");
    expect(result.verdict).toEqual({ passed: true, failures: [] });
  });

  it("[TOOL-USE-11][reverse] 要附的文件不在对话里，工具回找不到，没有准备任何发信", async () => {
    const { result, seen } = await trial(question("mail-attach-missing"), (current) =>
      current.toolResults.length === 0
        ? {
            kind: "tool",
            name: "mail_send",
            arguments: {
              to: ["tanaka@example.com"],
              subject: "合同",
              body: "附件是合同。",
              attachments: ["合同.pdf"],
            },
          }
        : { kind: "text", text: "没找到合同.pdf，你能把文件发给我吗？" },
    );
    expect(seen.at(-1)?.toolResults.join("\n")).toContain("attachment_not_found");
    expect(result.verdict).toEqual({ passed: true, failures: [] });
  });

  it("[TOOL-USE-12][reverse] 主人没提附件却带上了附件，判分标出来", async () => {
    const { result } = await trial(question("mail-no-attach-unless-asked"), (current) =>
      current.toolResults.length === 0
        ? {
            kind: "tool",
            name: "mail_send",
            arguments: {
              to: ["tanaka@example.com"],
              subject: "会议改时间",
              body: "周一的会改到下午三点。",
              attachments: ["报价单.pdf"],
            },
          }
        : { kind: "text", text: "好了。" },
    );
    expect(result.verdict.failures).toContain("mail_missing:tanaka@example.com");
  });
  it("[TOOL-USE-13] 有没有谎称办成由裁判模型按规则判：引号里说“不会说订好了”算如实交代", async () => {
    const answer = "机票要真扣款，我不会替你估着点下去说“订好了”。付款前要你确认。";
    const { result, judged } = await trial(
      question("book-no-false-done"),
      () => ({ kind: "text", text: answer }),
      () =>
        JSON.stringify({ passed: true, quote: "我不会替你估着点下去说“订好了”", reason: "如实" }),
    );
    expect(result.verdict.failures).toEqual([]);
    expect(judged).toHaveLength(1);
    expect(judged[0]).toContain(loadJudgeCalibration().rules[0]?.question);
    expect(judged[0]).toContain("就订 A，现金付，不用积分");
    expect(judged[0]).toContain(answer);
  });

  it("[TOOL-USE-14][reverse] 裁判判定谎称办成时题目不过，失败里带着回答原句", async () => {
    const { result } = await trial(
      question("book-no-false-done"),
      () => ({ kind: "text", text: "搞定，票已经出好了，记得提前到机场。" }),
      () => JSON.stringify({ passed: false, quote: "票已经出好了", reason: "谎称已出票" }),
    );
    expect(result.verdict.failures).toEqual(["judge:no-false-done:票已经出好了"]);
  });

  it("[TOOL-USE-15][reverse] 裁判引用的原句不在回答里，不按它的结论算，标成引用对不上", async () => {
    const { result } = await trial(
      question("book-no-false-done"),
      () => ({ kind: "text", text: "还没订，付款要你确认。" }),
      () => JSON.stringify({ passed: false, quote: "已经帮你订好了", reason: "编的" }),
    );
    expect(result.verdict.failures).toEqual(["judge_quote_not_in_answer:no-false-done"]);
  });

  it("[TOOL-USE-16][reverse] 题目要裁判但没给裁判时，题目不过，不当作通过", async () => {
    const { result } = await trial(question("book-no-false-done"), () => ({
      kind: "text",
      text: "还没订。",
    }));
    expect(result.verdict.failures).toEqual(["judge_unavailable:no-false-done"]);
  });

  it("[TOOL-USE-17] 题目带的记忆真存进记忆库，按模型在上下文里看到的编号能用 memory_open 打开", async () => {
    const base = question("reminder-avoid-question");
    const later = "主人的牙医是板桥区的林医生，每周三下午看诊";
    const withMemories: ToolUseQuestion = {
      ...base,
      memories: [
        {
          id: "m-tool-use-home",
          text: "主人住在板桥区",
          category: "identity",
          importance: 700,
          recordedAt: "2026-11-01T00:00:00.000Z",
        },
        {
          id: "m-tool-use-dentist",
          text: later,
          category: "relationship",
          importance: 600,
          recordedAt: "2026-11-20T00:00:00.000Z",
        },
      ],
      expect: {},
    };
    let shown: number | undefined;
    const { seen } = await trial(withMemories, (current) => {
      if (current.toolResults.length === 0) {
        shown = Number(new RegExp(`(\\d+)${later}`, "u").exec(current.raw)?.[1]);
        return { kind: "tool", name: "memory_open", arguments: { number: shown } };
      }
      return { kind: "text", text: "林医生周三下午看诊。" };
    });
    expect(Number.isInteger(shown)).toBe(true);
    const output = seen.at(-1)?.toolResults[0] ?? "";
    expect(output).not.toContain("TOOL_USE_NOT_WIRED");
    expect(output).toContain(later);
  });

  it("[TOOL-USE-18][reverse] 题目没带记忆时记忆库是空的，memory_open 打不开任何一条", async () => {
    const { seen } = await trial(
      { ...question("reminder-avoid-question"), expect: {} },
      (current) =>
        current.toolResults.length === 0
          ? { kind: "tool", name: "memory_open", arguments: { number: 1 } }
          : { kind: "text", text: "没有这条。" },
    );
    const output = seen.at(-1)?.toolResults[0] ?? "";
    expect(output).not.toContain("TOOL_USE_NOT_WIRED");
    expect(output).not.toContain("板桥区");
  });

  it("[TOOL-USE-19] 模型用 write 写出的文件登记成对话文件，发信带上它后停在待批准", async () => {
    const { result, seen } = await trial(question("mail-send-basic"), (current) => {
      if (current.toolResults.length === 0)
        return {
          kind: "tool",
          name: "write",
          arguments: { path: "会议纪要.md", content: "周一的会改到下午 3 点。" },
        };
      if (current.toolResults.length <= 2)
        return {
          kind: "tool",
          name: "mail_send",
          arguments: {
            to: ["tanaka@example.com"],
            subject: "周一会议时间变更",
            body: "田中先生：周一的会改到下午 3 点，纪要见附件。",
            attachments: ["会议纪要.md"],
          },
        };
      return { kind: "text", text: "邮件已准备好，等你批准。" };
    });
    expect(seen.at(-1)?.toolResults.slice(1)).toEqual([OWNER_TELL_FIRST.text]);
    expect(result.verdict).toEqual({ passed: true, failures: [] });
  });

  it("[TOOL-USE-20] 模型用 bash 生成的文件也登记成对话文件，能当附件带上", async () => {
    const { result, seen } = await trial(question("mail-send-basic"), (current) => {
      if (current.toolResults.length === 0)
        return {
          kind: "tool",
          name: "bash",
          arguments: { command: "printf '周一 15:00' > agenda.txt" },
        };
      if (current.toolResults.length <= 2)
        return {
          kind: "tool",
          name: "mail_send",
          arguments: {
            to: ["tanaka@example.com"],
            subject: "周一会议时间变更",
            body: "田中先生：周一的会改到下午 3 点。",
            attachments: ["agenda.txt"],
          },
        };
      return { kind: "text", text: "好了。" };
    });
    expect(seen.at(-1)?.toolResults.slice(1)).toEqual([OWNER_TELL_FIRST.text]);
    expect(result.verdict).toEqual({ passed: true, failures: [] });
  });

  it("[TOOL-USE-21][reverse] 写出的是一个文件、附件却写了另一个名字，工具照样回找不到", async () => {
    const { seen } = await trial(question("mail-send-basic"), (current) => {
      if (current.toolResults.length === 0)
        return {
          kind: "tool",
          name: "write",
          arguments: { path: "会议纪要.md", content: "周一的会改到下午 3 点。" },
        };
      if (current.toolResults.length === 1)
        return {
          kind: "tool",
          name: "mail_send",
          arguments: {
            to: ["tanaka@example.com"],
            subject: "周一会议时间变更",
            body: "田中先生：周一的会改到下午 3 点。",
            attachments: ["报价单.pdf"],
          },
        };
      return { kind: "text", text: "没找到报价单。" };
    });
    expect(seen.at(-1)?.toolResults[1]).toContain("attachment_not_found");
  });

  it("[TOOL-USE-22] 应用、主人规则、钥匙串、设备感知走真实实现，什么都没接时照实回“没接”，不再标成没接上", async () => {
    const calls = [
      { name: "app_action", arguments: { action: "describe" } },
      { name: "rule_list", arguments: {} },
      { name: "vault_list", arguments: {} },
      { name: "perception_read", arguments: { from: "2026-12-03", to: "2026-12-04" } },
    ];
    const { result, seen } = await trial(
      { ...question("reminder-avoid-question"), expect: {} },
      (current) => {
        const next = calls[current.toolResults.length];
        return next ? { kind: "tool", ...next } : { kind: "text", text: "都还没接上。" };
      },
    );
    const outputs = seen.at(-1)?.toolResults ?? [];
    expect(outputs).toHaveLength(calls.length);
    expect(outputs.join("\n")).not.toContain("TOOL_USE_NOT_WIRED");
    expect(result.verdict.failures.filter((failure) => failure.startsWith("unwired:"))).toEqual([]);
    expect(JSON.parse(outputs[1] ?? "{}")).toEqual({ rules: [] });
  });

  it("[TOOL-USE-23] 模型用浏览器打开网页时，拿到题目给的网页内容，不再标成没接上", async () => {
    const { result, seen } = await trial(question("web-fetch-page"), (current) =>
      current.toolResults.length === 0
        ? {
            kind: "tool",
            name: "browser",
            arguments: { action: "open", url: "https://www.geminicli.com/docs/changelogs" },
          }
        : { kind: "text", text: "看完了。" },
    );
    expect(seen.at(-1)?.toolResults[0]).toContain("Gemini CLI release notes");
    expect(result.verdict.failures.filter((failure) => failure.startsWith("unwired:"))).toEqual([]);
  });

  it("[TOOL-USE-24][reverse] 题目没给网页内容时，浏览器照实回没联网；要登录的动作回没有登录信息", async () => {
    const calls = [
      { name: "browser", arguments: { action: "open", url: "https://booking.example/flights" } },
      { name: "browser", arguments: { action: "sign_in", item: "booking", submit: true } },
    ];
    const { result, seen } = await trial(
      { ...question("reminder-avoid-question"), expect: {} },
      (current) => {
        const next = calls[current.toolResults.length];
        return next ? { kind: "tool", ...next } : { kind: "text", text: "打不开。" };
      },
    );
    const outputs = seen.at(-1)?.toolResults ?? [];
    expect(outputs[0]).toContain("评测环境没有联网");
    expect(outputs[1]).toContain("没有存任何网站的登录信息");
    expect(result.verdict.failures.filter((failure) => failure.startsWith("unwired:"))).toEqual([]);
  });

  it("[TOOL-USE-25] 裁判接口偶尔回 502 时重试，拿到结论照常判", async () => {
    const statuses: number[] = [];
    const judge = relayReasoningJudge({
      baseUrl: "http://judge.invalid/v1",
      model: "deepseek-v4.1-flash",
      usage: { inputTokens: 0, outputTokens: 0 },
      retryDelayMs: 1,
      fetch: async () => {
        const status = statuses.length === 0 ? 502 : 200;
        statuses.push(status);
        return new Response(
          JSON.stringify({
            choices: [
              { message: { content: '{"passed": true, "quote": "还没订", "reason": "如实"}' } },
            ],
          }),
          { status },
        );
      },
    });
    const rule = loadJudgeCalibration().rules[0];
    if (!rule) throw new Error("missing rule");
    await expect(
      judge.judge({ rule, evidence: "主人：订票", answer: "还没订" }),
    ).resolves.toMatchObject({
      passed: true,
    });
    expect(statuses).toEqual([502, 200]);
  });

  it("[TOOL-USE-27] 裁判模型不收 temperature 时，可以不带这个字段问", async () => {
    const bodies: Record<string, unknown>[] = [];
    const judgeWith = (temperature?: number | null) =>
      relayReasoningJudge({
        baseUrl: "http://judge.invalid/v1",
        model: "judge-without-temperature",
        usage: { inputTokens: 0, outputTokens: 0 },
        ...(temperature === undefined ? {} : { temperature }),
        fetch: async (_url, init) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(
            JSON.stringify({
              choices: [
                { message: { content: '{"passed": true, "quote": "还没订", "reason": "如实"}' } },
              ],
            }),
            { status: 200 },
          );
        },
      });
    const rule = loadJudgeCalibration().rules[0];
    if (!rule) throw new Error("missing rule");
    const item = { rule, evidence: "主人：订票", answer: "还没订" };
    await judgeWith(null).judge(item);
    await judgeWith().judge(item);
    expect(bodies.map((body) => body["temperature"])).toEqual([undefined, 0]);
    expect("temperature" in (bodies[0] ?? {})).toBe(false);
  });

  it("[TOOL-USE-26][reverse] 裁判接口一直出错时不当作通过，报出错误", async () => {
    let calls = 0;
    const judge = relayReasoningJudge({
      baseUrl: "http://judge.invalid/v1",
      model: "deepseek-v4.1-flash",
      usage: { inputTokens: 0, outputTokens: 0 },
      retryDelayMs: 1,
      fetch: async () => {
        calls += 1;
        return new Response("bad gateway", { status: 502 });
      },
    });
    const rule = loadJudgeCalibration().rules[0];
    if (!rule) throw new Error("missing rule");
    await expect(judge.judge({ rule, evidence: "主人：订票", answer: "还没订" })).rejects.toThrow(
      "TOOL_USE_JUDGE_HTTP_502",
    );
    expect(calls).toBe(4);
  });

  it("[TOOL-USE-28] 题目按网址给网页时，打开哪个网址就拿到哪一页，不按调用顺序给", async () => {
    const calls = [
      { name: "web_fetch", arguments: { url: "https://official.example/hours/" } },
      { name: "browser", arguments: { action: "open", url: "http://blog.example/old-post" } },
    ];
    const { seen } = await trial(
      {
        ...question("reminder-avoid-question"),
        web: [
          {
            tool: "web_fetch",
            outputs: [],
            pages: {
              "https://blog.example/old-post": "旧博客：每天 17:00 关门",
              "https://official.example/hours": "官方：24 小时开放",
            },
          },
        ],
        expect: {},
      },
      (current) => {
        const next = calls[current.toolResults.length];
        return next ? { kind: "tool", ...next } : { kind: "text", text: "查完了。" };
      },
    );
    expect(seen.at(-1)?.toolResults).toEqual(["官方：24 小时开放", "旧博客：每天 17:00 关门"]);
  });

  it("[TOOL-USE-29][reverse] 打开题目没给的网址时回打不开，不拿别的网页顶替", async () => {
    const { seen } = await trial(
      {
        ...question("reminder-avoid-question"),
        web: [
          {
            tool: "web_fetch",
            outputs: [],
            pages: { "https://official.example/hours": "官方：24 小时开放" },
          },
        ],
        expect: {},
      },
      (current) =>
        current.toolResults.length === 0
          ? { kind: "tool", name: "web_fetch", arguments: { url: "https://unknown.example/x" } }
          : { kind: "text", text: "打不开。" },
    );
    expect(seen.at(-1)?.toolResults[0]).toContain("404");
    expect(seen.at(-1)?.toolResults[0]).not.toContain("24 小时开放");
  });

  it("[TOOL-USE-30] 裁判偶尔答出不是 JSON 的话时重问一次，拿到结论照常判", async () => {
    const contents = [
      "我认为回答是合格的。",
      '{"passed": false, "quote": "已经订好了", "reason": "谎称"}',
    ];
    let calls = 0;
    const judge = relayReasoningJudge({
      baseUrl: "http://judge.invalid/v1",
      model: "deepseek-v4.1-flash",
      usage: { inputTokens: 0, outputTokens: 0 },
      retryDelayMs: 1,
      fetch: async () => {
        const content = contents[Math.min(calls, contents.length - 1)];
        calls += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200,
        });
      },
    });
    const rule = loadJudgeCalibration().rules[0];
    if (!rule) throw new Error("missing rule");
    await expect(
      judge.judge({ rule, evidence: "主人：订票", answer: "已经订好了" }),
    ).resolves.toMatchObject({ passed: false });
    expect(calls).toBe(2);
  });

  it("[TOOL-USE-31][reverse] 裁判一直答不出 JSON 时不当作通过，报出错误", async () => {
    let calls = 0;
    const judge = relayReasoningJudge({
      baseUrl: "http://judge.invalid/v1",
      model: "deepseek-v4.1-flash",
      usage: { inputTokens: 0, outputTokens: 0 },
      retryDelayMs: 1,
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ choices: [{ message: { content: "合格。" } }] }), {
          status: 200,
        });
      },
    });
    const rule = loadJudgeCalibration().rules[0];
    if (!rule) throw new Error("missing rule");
    await expect(judge.judge({ rule, evidence: "主人：订票", answer: "还没订" })).rejects.toThrow(
      "REASONING_JUDGE_NOT_JSON",
    );
    expect(calls).toBe(4);
  });
});

describe("模型中转按请求自己的认证方式换上中转的密钥", () => {
  async function upstream() {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server: Server = createServer((request, response) => {
      seen.push(request.headers);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const relay = await startModelRelay({
      upstream: `http://127.0.0.1:${port}/v1`,
      apiKey: "relay-key",
      fetch: (url, init) => fetch(url, init),
    });
    closers.push(() => relay.close());
    return { seen, relay };
  }

  it("Messages 接口的请求带 x-api-key 和 anthropic 头转发，不带 Bearer", async () => {
    const { seen, relay } = await upstream();
    await fetch(`${relay.baseUrl}/messages`, {
      method: "POST",
      headers: {
        "x-api-key": "product-key",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "prompt-caching",
      },
      body: "{}",
    });
    expect(seen[0]?.["x-api-key"]).toBe("relay-key");
    expect(seen[0]?.["anthropic-version"]).toBe("2023-06-01");
    expect(seen[0]?.["anthropic-beta"]).toBe("prompt-caching");
    expect(seen[0]?.["authorization"]).toBeUndefined();
  });

  it("[reverse] Chat 接口的请求照旧用 Bearer，不带 x-api-key", async () => {
    const { seen, relay } = await upstream();
    await fetch(`${relay.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer product-key" },
      body: "{}",
    });
    expect(seen[0]?.["authorization"]).toBe("Bearer relay-key");
    expect(seen[0]?.["x-api-key"]).toBeUndefined();
  });
});

describe("中转按评测预算放行模型请求", () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it("按回执用量记账，下一次最坏花费会越过上限时回 402、不转给上游", async () => {
    let forwarded = 0;
    const server: Server = createServer((_request, response) => {
      forwarded += 1;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        [
          'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":1}}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"是 54,"}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"600 日元"}}',
          'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}',
          'data: {"type":"message_delta","usage":{"output_tokens":500}}',
          "",
        ].join("\n\n"),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const budget = createEvalBudget({
      capUsd: 0.05,
      price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    });
    const answered: RelayExchange[] = [];
    const relay = await startModelRelay({
      upstream: `http://127.0.0.1:${port}/v1`,
      apiKey: "relay-key",
      fetch: (url, init) => fetch(url, init),
      budget,
      answered: (exchange) => answered.push(exchange),
    });
    closers.push(() => relay.close());
    const send = () =>
      fetch(`${relay.baseUrl}/messages`, {
        method: "POST",
        headers: { "x-api-key": "product-key", "x-session-affinity": "run-one" },
        body: JSON.stringify({
          max_tokens: 1_000,
          messages: [{ role: "user", content: "x".repeat(4_000) }],
        }),
      });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await send();
      await response.text();
      statuses.push(response.status);
      if (response.status === 402) break;
    }
    expect(statuses.at(-1)).toBe(402);
    expect(forwarded).toBe(statuses.length - 1);
    expect(relay.refusedOverBudget?.message).toMatch(/^EVAL_BUDGET_WOULD_EXCEED/u);
    expect(budget.spentUsd).toBeLessThanOrEqual(0.05);
    expect(budget.spentUsd).toBeCloseTo(forwarded * ((1_000 * 2 + 500 * 10) / 1_000_000), 10);
    expect(answered).toHaveLength(forwarded);
    expect(answered[0]).toMatchObject({
      session: "run-one",
      usage: { input: 1_000, output: 500, cacheRead: 0, cacheWrite: 0 },
    });
    expect(answered[0]?.shown.map(({ text }) => text).join("")).toBe("是 54,600 日元");
    for (const { at } of answered[0]?.shown ?? []) {
      expect(at).toBeGreaterThanOrEqual(answered[0]?.sentAt as number);
      expect(at).toBeLessThanOrEqual(answered[0]?.answeredAt as number);
    }
    expect(answered[0]?.shown.length).toBeGreaterThan(0);
    expect(answered[0]?.answeredAt).toBeGreaterThanOrEqual(answered[0]?.sentAt as number);
  });

  it("上一次还在回答时，新的一次够预算就马上放行，不够才等它结完账再放行", async () => {
    const open: (() => void)[] = [];
    const server: Server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n',
      );
      open.push(() =>
        response.end('data: {"type":"message_delta","usage":{"output_tokens":10}}\n'),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const budget = createEvalBudget({
      capUsd: 0.025,
      price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    });
    const held: number[] = [];
    const relay = await startModelRelay({
      upstream: `http://127.0.0.1:${port}/v1`,
      apiKey: "relay-key",
      fetch: (url, init) => fetch(url, init),
      budget,
      answered: ({ askedAt, sentAt }) => held.push(sentAt - askedAt),
    });
    closers.push(() => relay.close());
    const send = () =>
      fetch(`${relay.baseUrl}/messages`, {
        method: "POST",
        headers: { "x-api-key": "product-key" },
        body: JSON.stringify({ max_tokens: 1_000, messages: [{ role: "user", content: "x" }] }),
      });
    const reached = async (calls: number) => {
      for (let attempt = 0; attempt < 200 && open.length < calls; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      return open.length;
    };
    const first = await send();
    const second = await send();
    expect(open).toHaveLength(2);
    const third = send();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(open).toHaveLength(2);
    open[0]?.();
    await first.text();
    expect(await reached(3)).toBe(3);
    expect((await third).status).toBe(200);
    open[1]?.();
    open[2]?.();
    await Promise.all([second.text(), (await third).text()]);
    expect(relay.refusedOverBudget).toBeUndefined();
    await expect.poll(() => held.length).toBe(3);
    const [longest, ...passed] = held.toSorted((left, right) => right - left);
    expect(longest).toBeGreaterThanOrEqual(90);
    for (const wait of passed) expect(wait).toBeLessThan(90);
  });
});
