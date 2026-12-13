import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ConversationHead } from "@himawari-agent/application/runtime-port";
import { describe, expect, it } from "vitest";
import {
  capturePiToolBatch,
  inspectPiToolBatch,
  type PiToolBatchContinuation,
  piToolBatchSessionManager,
  restorePiToolBatch,
} from "../src/pi-tool-batch-continuation.ts";

function headOf(messages: readonly unknown[]): ConversationHead {
  return {
    runId: "run-batch",
    segmentId: "segment-batch",
    length: messages.length,
    dataClassification: "private",
  } as ConversationHead;
}

function stored(messages: readonly unknown[]): unknown[] {
  return JSON.parse(JSON.stringify(messages)) as unknown[];
}

function state() {
  const assistant: AssistantMessage = {
    role: "assistant",
    api: "openai-completions",
    provider: "fixture",
    model: "fixture",
    content: [
      { type: "text", text: "Run two reads" },
      { type: "toolCall", id: "first", name: "read", arguments: { path: "one" } },
      { type: "toolCall", id: "waiting", name: "read", arguments: { path: "two" } },
    ],
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 1,
  };
  const messages: AgentSession["agent"]["state"]["messages"] = [
    { role: "user", content: "Read both", timestamp: 0 },
    assistant,
    {
      role: "toolResult",
      toolCallId: "first",
      toolName: "read",
      content: [{ type: "text", text: "first result" }],
      isError: false,
      timestamp: 2,
    },
  ];
  const session = {
    messages,
    getActiveToolNames: () => ["read"],
    getToolDefinition: (name: string) =>
      name === "read" ? { name: "read", executionMode: "sequential" } : undefined,
  } as unknown as AgentSession;
  return { session, messages, assistant };
}
describe("tool-batch persisted-state integrity", () => {
  it("keeps only a position in the conversation record, and restores messages steered in and context blocks from it", () => {
    const f = state();
    f.messages.splice(
      1,
      0,
      {
        role: "custom",
        customType: "himawari.context.block",
        content: "Memory found for this turn.",
        display: false,
        timestamp: -6,
      } as unknown as (typeof f.messages)[number],
      {
        role: "custom",
        customType: "himawari.background.command",
        content: "The background command finished.",
        display: false,
        details: { taskRef: "task" },
        timestamp: -5,
      } as unknown as (typeof f.messages)[number],
    );
    const saved = capturePiToolBatch(f.session, "waiting", 3, headOf(f.messages));
    expect(saved).toEqual({
      version: "pi-tool-batch.v4",
      history: headOf(f.messages),
      assistantIndex: 3,
      waitingToolCallId: "waiting",
      completedToolCallIds: ["first"],
      completedStreamOrdinal: 3,
    });
    expect(JSON.stringify(saved)).not.toContain("Read both");
    const resumed = piToolBatchSessionManager(saved, stored(f.messages), "/workspace", {
      id: "restored",
    });
    expect(resumed.sessionManager.getSessionId()).toBe("restored");
    expect(resumed.sessionManager.buildSessionContext().messages).toMatchObject([
      { role: "user", content: "Read both" },
      { role: "custom", content: "Memory found for this turn." },
      { role: "custom", content: "The background command finished." },
    ]);
    expect(resumed.batch.assistant).toEqual(f.assistant);
  });

  it("refuses to save a checkpoint while the conversation record lags behind the session", () => {
    const f = state();
    expect(() =>
      capturePiToolBatch(f.session, "waiting", 3, headOf(f.messages.slice(0, -1))),
    ).toThrow("PI_CONTINUATION_HISTORY_BEHIND");
  });

  it("refuses to restore from a record that does not hold what the checkpoint points at", () => {
    const f = state();
    const saved = capturePiToolBatch(f.session, "waiting", 3, headOf(f.messages));
    expect(() => piToolBatchSessionManager(saved, undefined, "/workspace")).toThrow(
      "PI_CONTINUATION_HISTORY_INVALID",
    );
    expect(() =>
      piToolBatchSessionManager(saved, stored(f.messages.slice(0, -1)), "/workspace"),
    ).toThrow("PI_CONTINUATION_HISTORY_INVALID");
    const swapped = stored(f.messages);
    (swapped[2] as { toolCallId: string }).toolCallId = "another";
    expect(() => piToolBatchSessionManager(saved, swapped, "/workspace")).toThrow(
      "PI_CONTINUATION_RESULTS_INVALID",
    );
    expect(() =>
      piToolBatchSessionManager({ ...saved, assistantIndex: 0 }, stored(f.messages), "/workspace"),
    ).toThrow("PI_CONTINUATION_BATCH_INVALID");
  });

  it("treats a registered but inactive parallel tool as sequential, like the active tool list does", () => {
    const f = state();
    const parallelRead = (name: string) =>
      name === "read" ? { name: "read", executionMode: "parallel" } : undefined;
    const inactive = {
      messages: f.session.messages,
      getActiveToolNames: () => [],
      getToolDefinition: parallelRead,
    } as unknown as AgentSession;
    expect(capturePiToolBatch(inactive, "waiting", 3, headOf(f.messages)).parallel).toBeUndefined();
    const active = {
      messages: f.session.messages,
      getActiveToolNames: () => ["read"],
      getToolDefinition: parallelRead,
    } as unknown as AgentSession;
    expect(() => capturePiToolBatch(active, "waiting", 3, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_RESULTS_INVALID",
    );
  });

  it("restores an independent copy of the batch and replays the assistant once", async () => {
    const f = state();
    const saved = capturePiToolBatch(f.session, "waiting", 3, headOf(f.messages));
    const history = stored(f.messages);
    const resumed = piToolBatchSessionManager(saved, history, "/workspace");
    (history[1] as AssistantMessage).content.splice(0);
    expect(resumed.batch.assistant.content).toHaveLength(3);
    expect(resumed.sessionManager.buildSessionContext().messages).toEqual([
      { role: "user", content: "Read both", timestamp: 0 },
    ]);
    const restored = restorePiToolBatch(f.session, resumed.batch);
    expect(restored.completedStreamOrdinal).toBe(3);
    const stream = restored.takeReplay();
    if (!stream) throw new Error("Missing one-shot replay");
    const events = [];
    for await (const event of stream) events.push(event);
    expect(events.map((event) => event.type)).toEqual(["start", "done"]);
    expect(await stream.result()).toEqual(f.assistant);
    expect(restored.takeReplay()).toBeUndefined();
    const first = restored.completedResult("first", "read");
    if (!first) throw new Error("Missing completed result");
    first.content.splice(0);
    expect(resumed.batch.completedResults[0]?.content).toHaveLength(1);
    expect(restored.completedResult("first", "read")).toBeUndefined();
    expect(restored.completedResult("waiting", "read")).toBeUndefined();
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid stream ordinal %s",
    (ordinal) => {
      const { session, messages } = state();
      expect(() => capturePiToolBatch(session, "waiting", ordinal, headOf(messages))).toThrow(
        "PI_CONTINUATION_BATCH_INVALID",
      );
    },
  );
  it.each(["stop", "error", "aborted", "length"] as const)(
    "refuses a %s message as a resumable batch",
    (reason) => {
      const f = state();
      f.assistant.stopReason = reason;
      expect(() => capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages))).toThrow(
        "PI_CONTINUATION_BATCH_INVALID",
      );
    },
  );
  it("rejects an absent assistant or a waiting call from another batch", () => {
    const f = state();
    expect(() => capturePiToolBatch(f.session, "foreign", 1, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_BATCH_INVALID",
    );
    f.messages.splice(1);
    expect(() => capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_BATCH_INVALID",
    );
  });
  it.each(["empty", "assistant"])("rejects an invalid %s prefix", (kind) => {
    const f = state();
    if (kind === "empty") f.messages.shift();
    else f.messages[0] = structuredClone(f.assistant);
    expect(() => capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_PREFIX_INVALID",
    );
  });
  it("rejects duplicate call identities even when result counts match", () => {
    const f = state();
    f.assistant.content.push({
      type: "toolCall",
      id: "first",
      name: "read",
      arguments: {},
    });
    expect(() => capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_RESULTS_INVALID",
    );
  });
  it("requires every preceding result to belong to the matching completed tool", () => {
    const f = state();
    f.messages[2] = { role: "user", content: "unrelated", timestamp: 2 };
    expect(() => capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages))).toThrow(
      "PI_CONTINUATION_RESULTS_INVALID",
    );
  });
  it.each(["pi-tool-batch.v1", "pi-tool-batch.v2"])(
    "refuses the obsolete %s snapshot on restore and skips it on inspection",
    (version) => {
      const f = state();
      const saved = capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages));
      const obsolete = {
        ...saved,
        version,
      } as unknown as PiToolBatchContinuation;
      expect(() => piToolBatchSessionManager(obsolete, stored(f.messages), "/workspace")).toThrow(
        "PI_CONTINUATION_VERSION_INVALID",
      );
      expect(inspectPiToolBatch(obsolete)).toBeUndefined();
      expect(inspectPiToolBatch(saved)).toEqual({
        completedStreamOrdinal: 1,
        completedToolCallIds: ["first"],
        waitingToolCallId: "waiting",
      });
    },
  );
  it("still restores a v3 checkpoint saved before the conversation record existed", () => {
    const f = state();
    const manager = SessionManager.inMemory("/workspace");
    manager.appendMessage(f.messages[0] as never);
    const legacy = {
      version: "pi-tool-batch.v3",
      entries: manager.getBranch(),
      systemPrompt: "Keep authorization",
      assistant: f.assistant,
      completedResults: [f.messages[2]],
      waitingToolCallId: "waiting",
      completedStreamOrdinal: 2,
    } as unknown as PiToolBatchContinuation;
    const resumed = piToolBatchSessionManager(legacy, undefined, "/workspace");
    expect(resumed.sessionManager.buildSessionContext().messages).toMatchObject([
      { role: "user", content: "Read both" },
    ]);
    expect(resumed.batch.completedResults.map((result) => result.toolCallId)).toEqual(["first"]);
    expect(inspectPiToolBatch(legacy)).toEqual({
      completedStreamOrdinal: 2,
      completedToolCallIds: ["first"],
      waitingToolCallId: "waiting",
    });
  });
  it("does not consume a result when a caller supplies a mismatched tool name", () => {
    const f = state();
    const saved = capturePiToolBatch(f.session, "waiting", 1, headOf(f.messages));
    const restored = restorePiToolBatch(
      f.session,
      piToolBatchSessionManager(saved, stored(f.messages), "/workspace").batch,
    );
    expect(() => restored.completedResult("first", "write")).toThrow(
      "PI_CONTINUATION_RESULT_TOOL_MISMATCH",
    );
    expect(restored.completedResult("first", "read")?.toolName).toBe("read");
  });
});
