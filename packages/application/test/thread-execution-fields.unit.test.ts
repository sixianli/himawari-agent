import { createRunId } from "@himawari-agent/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type AppFieldTitles,
  ThreadExecutionProjection,
} from "../src/services/thread-execution-projection.js";

const AT = "2026-12-22T03:00:00.000Z";
const RUN = createRunId("run-fields");

function reading(
  call: { name: string; arguments: Record<string, unknown> },
  answer: string,
  options: { answerLocale: string; appFieldTitles?: AppFieldTitles },
) {
  const stored = new Map<string, unknown>([
    ["call-event", { role: "assistant", phase: "ended", payloadRef: "call" }],
    [
      "call",
      { role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "call-1", ...call }] },
    ],
    [
      "answer-event",
      { role: "toolResult", phase: "ended", toolCallId: "call-1", payloadRef: "answer" },
    ],
    ["answer", { toolName: call.name, content: [{ type: "text", text: answer }] }],
  ]);
  const event = (sequence: number, payloadRef: string) => ({
    id: `event-${sequence}`,
    ownerId: "owner",
    agentId: "agent",
    sessionId: "session",
    threadId: "thread",
    runId: RUN,
    turnId: null,
    parentEventId: null,
    causationId: null,
    correlationId: "correlation",
    sequence,
    occurredAt: AT,
    recordedAt: AT,
    actorId: "runtime",
    dataClassification: "private",
    eventType: "runtime.message",
    payloadRef,
  });
  const projection = new ThreadExecutionProjection({
    threads: {
      read: async () => ({ status: "active", answerLocale: options.answerLocale }),
      listRuns: async () => [
        {
          runId: RUN,
          revision: 1,
          status: "running",
          createdAt: AT,
          updatedAt: AT,
          background: null,
          backgroundCommands: [],
        },
      ],
    },
    trace: { readRun: async () => [event(1, "call-event"), event(2, "answer-event")] },
    payloads: () => ({
      get: async (ref: string) => ({
        ref,
        dataClassification: "private",
        contentType: "application/json",
        ciphertext: new TextEncoder().encode(JSON.stringify(stored.get(ref))),
      }),
    }),
    protector: {
      unprotect: async ({ payload }: { payload: { ciphertext: Uint8Array } }) => payload.ciphertext,
    },
    ...(options.appFieldTitles ? { appFieldTitles: options.appFieldTitles } : {}),
  } as unknown as ConstructorParameters<typeof ThreadExecutionProjection>[0]);
  return projection.read({
    ownerId: "owner",
    agentId: "agent",
    threadId: "thread",
    runId: RUN,
    afterSequence: 0,
    limit: 100,
  });
}

describe("[ADR-0385] names of the fields in a recorded step", () => {
  it("sends the names of what went in with the call and of what came out with the result", async () => {
    const { records } = await reading(
      { name: "web_fetch", arguments: { url: "https://example.com", activity: "打开网页" } },
      JSON.stringify({ url: "https://example.com", notice: "资料", markdown: "正文" }),
      { answerLocale: "zh-CN" },
    );
    const [call, result] = records.filter(({ kind }) => kind === "tool");
    expect(call?.fields).toEqual([{ key: "url", label: "网址", role: "content" }]);
    expect(result?.output).toContain("markdown");
    expect(result?.fields.map(({ key, role }) => [key, role])).toEqual([
      ["markdown", "content"],
      ["url", "origin"],
      ["notice", "model"],
    ]);
  });

  it("asks a connected app's own titles by the app and tool named in both the call and its result", async () => {
    const appFieldTitles = vi.fn<AppFieldTitles>(() => ({ sprint: "Sprint name" }));
    const { records } = await reading(
      {
        name: "app_action",
        arguments: {
          action: "call",
          app: "linear",
          tool: "list_issues",
          arguments: { sprint: "7" },
        },
      },
      JSON.stringify({
        app: "linear",
        tool: "list_issues",
        content: [{ type: "text", text: JSON.stringify({ sprint: "7" }) }],
      }),
      { answerLocale: "zh-CN", appFieldTitles },
    );
    const steps = records.filter(({ kind }) => kind === "tool");
    expect(steps).toHaveLength(2);
    for (const { fields } of steps)
      expect(fields).toContainEqual({ key: "sprint", label: "Sprint name", role: "content" });
    expect(appFieldTitles.mock.calls).toEqual([
      ["linear", "list_issues"],
      ["linear", "list_issues"],
    ]);
  });

  it("[ADR-0453] the step that left the phone on the payment page shows it is waiting for you, any other result keeps its own motion", async () => {
    const motionAfter = async (done: Record<string, unknown>) => {
      const { records } = await reading(
        {
          name: "device_action",
          arguments: { action: "phone_apps.look_up", arguments: { app: "示例外卖" } },
        },
        JSON.stringify({ done: true, evidence: { done } }),
        { answerLocale: "zh-CN" },
      );
      return records.filter(({ kind }) => kind === "tool").map(({ motion }) => motion);
    };
    expect(await motionAfter({ ready: "乙店冰美式 4.3 元", steps: [] })).toEqual([
      "mobile.tap",
      "mobile.wait",
    ]);
    for (const other of [{ answer: "照片，42 GB" }, { stopped: "点了没反应" }])
      expect((await motionAfter(other))[1]).not.toBe("mobile.wait");
  });

  it("[reverse] names nothing in a result that is plain text", async () => {
    const { records } = await reading(
      { name: "bash", arguments: { command: "ls" } },
      "a.txt\nb.txt",
      { answerLocale: "zh-CN" },
    );
    expect(records.filter(({ kind }) => kind === "tool").at(-1)?.fields).toEqual([]);
  });
});
