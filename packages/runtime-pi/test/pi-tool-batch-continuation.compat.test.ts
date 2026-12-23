import { createInitialSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ConversationHead } from "@himawari-agent/application/runtime-port";
import { describe, expect, it } from "vitest";
import {
  capturePiToolBatch,
  type PiToolBatchContinuation,
  piToolBatchSessionManager,
  type RestoredPiToolBatch,
  restorePiToolBatch,
} from "../src/pi-tool-batch-continuation.js";
import { createFauxModelFixture } from "./faux-model-fixture.js";

const CONTROLLED_PROMPT = "Use controlled_action.";
const LOOKUP_PROMPT = "Use lookup.";

type StoredBatch = Omit<RestoredPiToolBatch, "completedResults"> & {
  completedResults: RestoredPiToolBatch["completedResults"][number][];
};

function oneRequestHead(session: AgentSession, systemPrompt: string) {
  const previous = session.agent.transformContext;
  session.agent.transformContext = async (messages, signal) => {
    const current = previous ? await previous(messages, signal) : messages;
    const head = createInitialSystemMessage(systemPrompt, getCurrentTools(current as never));
    return [...(head ? [head] : []), ...current.filter((message) => message.role !== "system")];
  };
}

function recordedHistory(messages: readonly { readonly role: string }[]) {
  const history = JSON.parse(
    JSON.stringify(messages.filter((message) => message.role !== "system")),
  ) as unknown[];
  const head = {
    runId: "run-batch",
    segmentId: "segment-batch",
    length: history.length,
    dataClassification: "private",
  } as ConversationHead;
  return { history, head };
}

describe("pinned Pi tool-batch continuation", () => {
  it("restores a multi-tool batch in a new session without another first model request", async () => {
    const model = await createFauxModelFixture("完成", [
      { name: "controlled_action", id: "confirmed", arguments: { value: "first" } },
      { name: "controlled_action", id: "waiting", arguments: { value: "second" } },
    ]);
    const binding = await model.models.resolve(model.descriptor.ref);
    const completed = new Map<string, string>();
    const effects: string[] = [];
    let approved = false;
    let saved: PiToolBatchContinuation | undefined;
    let history: unknown[] = [];
    const sessions: Awaited<ReturnType<typeof createAgentSession>>["session"][] = [];
    async function freshSession(sessionManager = SessionManager.inMemory(process.cwd())) {
      const settingsManager = SettingsManager.inMemory(
        {
          compaction: { enabled: false },
          retry: { enabled: false },
          defaultTools: [],
        },
        { projectTrusted: false },
      );
      const resourceLoader = new DefaultResourceLoader({
        cwd: process.cwd(),
        agentDir: process.cwd(),
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: CONTROLLED_PROMPT,
      });
      await resourceLoader.reload();
      const tool: ToolDefinition = {
        name: "controlled_action",
        label: "controlled action",
        description: "Controlled test action",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        } as ToolDefinition["parameters"],
        executionMode: "sequential",
        execute: async (id, parameters) => {
          const session = sessions.at(-1);
          if (!session) throw new Error("Missing test session");
          if (!approved && id === "waiting") {
            const recorded = recordedHistory(session.messages);
            history = recorded.history;
            saved = capturePiToolBatch(session, id, 1, recorded.head);
            session.agent.abort();
            throw new Error("PRODUCT_SUSPENDED");
          }
          const previous = completed.get(id);
          if (previous) return { content: [{ type: "text", text: previous }], details: {} };
          const value = (parameters as { value: string }).value;
          effects.push(value);
          completed.set(id, value);
          return { content: [{ type: "text", text: value }], details: {} };
        },
      };
      const { session } = await createAgentSession({
        cwd: process.cwd(),
        model: binding.model,
        modelRuntime: binding.modelRuntime,
        noTools: "all",
        tools: [tool.name],
        customTools: [tool],
        settingsManager,
        resourceLoader,
        sessionManager,
      });
      oneRequestHead(session, CONTROLLED_PROMPT);
      sessions.push(session);
      return session;
    }
    try {
      const first = await freshSession();
      await first.prompt("Execute both controlled actions.");
      expect(saved).toBeDefined();
      expect(effects).toEqual(["first"]);
      expect(model.observed).toHaveLength(1);
      first.dispose();
      approved = true;
      const snapshot = JSON.parse(JSON.stringify(saved)) as PiToolBatchContinuation;
      expect(JSON.stringify(snapshot)).not.toContain("Execute both controlled actions.");
      expect(() =>
        piToolBatchSessionManager(snapshot, history.slice(0, -1), process.cwd()),
      ).toThrow("PI_CONTINUATION_HISTORY_INVALID");
      const resumed = piToolBatchSessionManager(snapshot, history, process.cwd());
      const second = await freshSession(resumed.sessionManager);
      expect(second.messages.filter((m) => m.role === "user")).toHaveLength(1);
      const completed = (value: StoredBatch) => {
        const result = value.completedResults[0];
        if (!result) throw new Error("TEST_COMPLETED_RESULT_MISSING");
        return result;
      };
      for (const mutate of [
        (value: StoredBatch) => {
          value.completedResults.splice(0);
        },
        (value: StoredBatch) => {
          value.completedResults.push(structuredClone(completed(value)));
        },
        (value: StoredBatch) => {
          completed(value).toolCallId = "another-call";
        },
        (value: StoredBatch) => {
          completed(value).toolName = "another-tool";
        },
        (value: StoredBatch) => {
          completed(value).details = { productOutcome: "result_unknown" };
        },
      ]) {
        const invalid = structuredClone(resumed.batch) as StoredBatch;
        mutate(invalid);
        expect(() => restorePiToolBatch(second, invalid)).toThrow(
          "PI_CONTINUATION_RESULTS_INVALID",
        );
      }
      const probe = restorePiToolBatch(second, resumed.batch);
      expect(() => probe.completedResult("confirmed", "wrong-name")).toThrow(
        "PI_CONTINUATION_RESULT_TOOL_MISMATCH",
      );
      expect(probe.completedResult("confirmed", "controlled_action")?.content).toEqual([
        { type: "text", text: "first" },
      ]);
      expect(probe.completedResult("confirmed", "controlled_action")).toBeUndefined();
      expect(probe.completedResult("waiting", "controlled_action")).toBeUndefined();
      const restored = restorePiToolBatch(second, resumed.batch);
      const providerStream = second.agent.streamFunction;
      let ordinal = restored.completedStreamOrdinal;
      const actualOrdinals: number[] = [];
      second.agent.streamFunction = (model, context, options) => {
        const replay = restored.takeReplay();
        if (replay) return replay;
        actualOrdinals.push(++ordinal);
        if (!providerStream) throw new Error("Missing Pi provider");
        return providerStream(model, context, options);
      };
      await second.agent.continue();
      await second.waitForIdle();
      expect(effects).toEqual(["first", "second"]);
      expect(actualOrdinals).toEqual([2]);
      expect(model.observed).toHaveLength(2);
      const followup = model.observed[1] as {
        messages: { role: string; toolCallId?: string; content: unknown }[];
      };
      expect(
        followup.messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId),
      ).toEqual(["confirmed", "waiting"]);
      expect(JSON.stringify(followup)).not.toContain("PRODUCT_SUSPENDED");
      const before = (model.observed[0] as { transcript: unknown[] }).transcript;
      const after = (model.observed[1] as { transcript: unknown[] }).transcript;
      expect(before.length).toBeGreaterThan(1);
      expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
      expect(second.messages.at(-1)).toMatchObject({
        role: "assistant",
        stopReason: "stop",
      });
    } finally {
      for (const session of sessions) session.dispose();
    }
  });

  it("[NL-1] runs a read-only batch concurrently and restores it without frozen results", async () => {
    const model = await createFauxModelFixture("完成", [
      { name: "lookup", id: "confirmed", arguments: { value: "first" } },
      { name: "lookup", id: "waiting", arguments: { value: "second" } },
    ]);
    const binding = await model.models.resolve(model.descriptor.ref);
    const completed = new Map<string, string>();
    const effects: string[] = [];
    let approved = false;
    let saved: PiToolBatchContinuation | undefined;
    let history: unknown[] = [];
    let releaseFirst: () => void = () => {};
    const waitingStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sessions: Awaited<ReturnType<typeof createAgentSession>>["session"][] = [];
    async function freshSession(
      executionMode: "parallel" | "sequential",
      sessionManager = SessionManager.inMemory(process.cwd()),
    ) {
      const settingsManager = SettingsManager.inMemory(
        { compaction: { enabled: false }, retry: { enabled: false }, defaultTools: [] },
        { projectTrusted: false },
      );
      const resourceLoader = new DefaultResourceLoader({
        cwd: process.cwd(),
        agentDir: process.cwd(),
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: LOOKUP_PROMPT,
      });
      await resourceLoader.reload();
      const tool: ToolDefinition = {
        name: "lookup",
        label: "lookup",
        description: "Read-only test lookup",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        } as ToolDefinition["parameters"],
        executionMode,
        execute: async (id, parameters) => {
          const session = sessions.at(-1);
          if (!session) throw new Error("Missing test session");
          if (!approved && id === "confirmed")
            await Promise.race([
              waitingStarted,
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error("TEST_BATCH_NOT_CONCURRENT")), 2000),
              ),
            ]);
          if (!approved && id === "waiting") {
            releaseFirst();
            const recorded = recordedHistory(session.messages);
            history = recorded.history;
            saved = capturePiToolBatch(session, id, 1, recorded.head);
            session.agent.abort();
            throw new Error("PRODUCT_SUSPENDED");
          }
          const previous = completed.get(id);
          if (previous) return { content: [{ type: "text", text: previous }], details: {} };
          const value = (parameters as { value: string }).value;
          effects.push(value);
          completed.set(id, value);
          return { content: [{ type: "text", text: value }], details: {} };
        },
      };
      const { session } = await createAgentSession({
        cwd: process.cwd(),
        model: binding.model,
        modelRuntime: binding.modelRuntime,
        noTools: "all",
        tools: [tool.name],
        customTools: [tool],
        settingsManager,
        resourceLoader,
        sessionManager,
      });
      oneRequestHead(session, LOOKUP_PROMPT);
      sessions.push(session);
      return session;
    }
    try {
      const first = await freshSession("parallel");
      await first.prompt("Look up both values.");
      expect(effects).toEqual(["first"]);
      expect(saved).toMatchObject({
        waitingToolCallId: "waiting",
        completedToolCallIds: [],
        parallel: true,
      });
      first.dispose();
      approved = true;
      const snapshot = JSON.parse(JSON.stringify(saved)) as PiToolBatchContinuation;
      const resumed = piToolBatchSessionManager(snapshot, history, process.cwd());
      const sequential = await freshSession("sequential");
      expect(() => restorePiToolBatch(sequential, structuredClone(resumed.batch))).toThrow(
        "PI_CONTINUATION_PARALLEL_BATCH_INVALID",
      );
      expect(() =>
        restorePiToolBatch(sequential, {
          ...structuredClone(resumed.batch),
          parallel: false,
        }),
      ).toThrow("PI_CONTINUATION_RESULTS_INVALID");
      const second = await freshSession("parallel", resumed.sessionManager);
      const restored = restorePiToolBatch(second, resumed.batch);
      const providerStream = second.agent.streamFunction;
      second.agent.streamFunction = (model, context, options) => {
        const replay = restored.takeReplay();
        if (replay) return replay;
        if (!providerStream) throw new Error("Missing Pi provider");
        return providerStream(model, context, options);
      };
      await second.agent.continue();
      await second.waitForIdle();
      expect(effects).toEqual(["first", "second"]);
      expect(model.observed).toHaveLength(2);
      const followup = model.observed[1] as {
        messages: { role: string; toolCallId?: string; content: unknown }[];
      };
      expect(
        followup.messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId),
      ).toEqual(["confirmed", "waiting"]);
      expect(JSON.stringify(followup)).not.toContain("PRODUCT_SUSPENDED");
    } finally {
      for (const session of sessions) session.dispose();
    }
  });
});
