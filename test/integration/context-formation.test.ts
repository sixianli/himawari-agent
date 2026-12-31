import type {
  ContextConversationRecall,
  ContextConversationRecallRequest,
  DecisionLedgerWrite,
  FoundConversations,
  MessageEffortPort,
  RunArtifactKey,
} from "@himawari-agent/application";
import {
  ContextFormationService,
  RecallOnItsWay,
  RecallPickJudgment,
  RuntimeHistoryService,
  SessionTraceRecorder,
} from "@himawari-agent/application";
import {
  createAgentId,
  createOwnerId,
  createRunId,
  createSessionId,
  createThreadId,
} from "@himawari-agent/domain";
import { historyKeptSince } from "@himawari-agent/runtime-pi";
import { createReferenceAdapterSet, DeterministicFailureScheduler } from "@himawari-agent/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AskedJudgment,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

const OWNER_ID = createOwnerId("owner-context");
const AGENT_ID = createAgentId("agent-context");
const SESSION_ID = createSessionId("session-context");
const THREAD_ID = createThreadId("thread-context");
const RUN_ID = createRunId("run-context");
const T0 = "2026-08-25T00:00:00.000Z";
const T1 = "2026-08-25T00:00:01.000Z";

let judging: JudgmentService;
let needed: (item: string) => boolean = () => true;
beforeAll(async () => {
  judging = await startJudgmentService({
    kinds: ["recallPick"],
    settings: { timeoutMs: 1_000 },
    answer: ({ data }: AskedJudgment) => ({
      answers: (data["items"] as readonly { readonly id: string }[]).map((item) => ({
        id: item.id,
        choice: needed(JSON.stringify(item)) ? "needed" : "not_needed",
        confidence: 90,
      })),
    }),
  });
});
beforeEach(() => {
  needed = () => true;
  judging.asked.length = 0;
});
afterAll(() => judging.close());

type Adapters = ReturnType<typeof createReferenceAdapterSet>;

async function putText(adapters: Adapters, ref: string, text: string): Promise<void> {
  await adapters.payload.put(
    await adapters.payloadProtector.protect({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      ref,
      dataClassification: "private",
      contentType: "text/plain",
      plaintext: new TextEncoder().encode(text),
      createdAt: T0,
    }),
  );
}

function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), opened };
}

function foundConversations(
  recalled: ContextConversationRecall,
  turns: FoundConversations["turns"] = [
    {
      id: "turn-books",
      day: "2026-08-20",
      lines: [
        { from: "user", text: "推荐一本科幻小说" },
        { from: "himawari", text: "读《三体》。" },
      ],
    },
  ],
) {
  const requests: ContextConversationRecallRequest[] = [];
  const attached: { readonly needed: readonly string[]; readonly complete: boolean }[] = [];
  return {
    requests,
    attached,
    find: async (request: ContextConversationRecallRequest): Promise<FoundConversations> => {
      requests.push(request);
      return {
        turns,
        complete: true,
        attach: async (chosen, complete) => {
          attached.push({ needed: [...chosen], complete });
          return chosen.size > 0 || !complete ? recalled : undefined;
        },
      };
    },
  };
}

async function seedMemory(
  adapters: Adapters,
  input: {
    readonly id: string;
    readonly contentRef: string;
    readonly sourceRef: string;
    readonly searchTerms: readonly string[];
    readonly dataClassification: "private" | "restricted";
  },
): Promise<void> {
  const { memory } = adapters;
  await putText(adapters, input.contentRef, input.searchTerms.join(" "));
  await memory.proposeWrite({
    id: `proposal-${input.id}`,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    contentRef: input.contentRef,
    sourceRef: input.sourceRef,
    searchTerms: input.searchTerms,
    dataClassification: input.dataClassification,
    proposedAt: T0,
  });
  await memory.commitWrite(`proposal-${input.id}`, input.id, T1);
}

function createService(
  ledger?: { append(write: DecisionLedgerWrite): Promise<void> },
  effort?: MessageEffortPort,
) {
  const adapters = createReferenceAdapterSet({ scope: { ownerId: OWNER_ID, agentId: AGENT_ID } });
  const trace = new SessionTraceRecorder({
    trace: adapters.trace,
    artifacts: adapters.runPayloadArtifacts,
    protector: adapters.payloadProtector,
    audit: adapters.audit,
    clock: adapters.clock,
    ids: adapters.ids,
  });
  return {
    adapters,
    service: new ContextFormationService({
      memory: adapters.memory,
      pick: new RecallPickJudgment(judging.judge),
      trace,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
      ...(effort ? { effort } : {}),
      ...(ledger
        ? {
            ledger: {
              append: (write: DecisionLedgerWrite) => ledger.append(write),
              appendIfChanged: async ({ write }: { readonly write: DecisionLedgerWrite }) => {
                await ledger.append(write);
                return true;
              },
            },
          }
        : {}),
    }),
  };
}

function request(sourceType: "user_message" | "schedule" | "external_event") {
  return {
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    sessionId: SESSION_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
    trigger: {
      id: `trigger-${sourceType}`,
      sourceType,
      payloadRef: `payload-trigger-${sourceType}`,
      occurredAt: T1,
    },
    threadMessages: [
      {
        id: "message-context-01",
        role: "user" as const,
        payloadRef: "payload-thread-message-01",
        occurredAt: T0,
      },
    ],
    sourceWatermark: null,
    policyVersion: "context-policy-v1",
    policies: [{ ref: "policy-owner-01", payloadRef: "payload-policy-owner-01" }],
    memoryQueryRef: "payload-memory-query-01",
    memoryQueryText: "今晚吃什么",
    memoryQueryTerms: ["beef", "dinner"],
    memoryLimit: 10,
    capabilities: [
      {
        ref: "restaurant-search",
        version: "1.0.0",
        summaryRef: "payload-capability-summary-01",
        authorizationRef: "policy-readonly-search",
      },
    ],
    correlationId: `correlation-${sourceType}`,
    causationId: `trigger-event-${sourceType}`,
    parentEventId: null,
    actorId: "run-coordinator",
    dataClassification: "private" as const,
  };
}

describe("Task 9 Memory and context formation", () => {
  it("searches memory while the owner profile is still being composed", async () => {
    const adapters = createReferenceAdapterSet({ scope: { ownerId: OWNER_ID, agentId: AGENT_ID } });
    const trace = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    let releaseProfile = () => {};
    const profileHeld = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });
    const steps: string[] = [];
    const service = new ContextFormationService({
      memory: {
        search: async (input) => {
          steps.push("search.started");
          releaseProfile();
          return adapters.memory.search(input);
        },
      },
      profile: {
        compose: async () => {
          steps.push("profile.started");
          await profileHeld;
          steps.push("profile.finished");
          return { blocks: [], memoryIds: [], unlisted: [] };
        },
      },
      trace,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
    });

    await service.form(request("user_message"));

    expect(steps).toEqual(["profile.started", "search.started", "profile.finished"]);
  });

  it("freezes historical cancellation with the selected message across replay", async () => {
    const { service } = createService();
    const input = request("user_message");
    const previous = input.threadMessages[0];
    if (!previous) throw new Error("Expected history");
    const runState = { runId: createRunId("run-previous"), status: "cancelled" as const };
    const formed = await service.form({
      ...input,
      threadMessages: [{ ...previous, runState }],
    });
    expect(formed.envelope.history[0]).toMatchObject({ runState });
    const replayed = await service.form(input);
    expect(replayed.envelope.history[0]).toMatchObject({ runState });
  });

  it("replays an existing context artifact without reselecting after Trace failure", async () => {
    const failures = new DeterministicFailureScheduler();
    failures.failOn("trace.append", 4);
    const adapters = createReferenceAdapterSet({
      failures,
      scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    });
    const trace = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    const service = new ContextFormationService({
      memory: adapters.memory,
      trace,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    await expect(service.form(request("user_message"))).rejects.toMatchObject({
      code: "PORT_INJECTED_FAILURE",
    });
    const search = vi.spyOn(adapters.memory, "search");

    const replayed = await service.form({
      ...request("user_message"),
      memoryQueryTerms: ["changed", "after", "failure"],
    });

    const contextArtifact = await adapters.runPayloadArtifacts.lookup({
      runId: RUN_ID,
      purpose: "context",
      operationKey: `context:${RUN_ID}` as RunArtifactKey,
    });
    expect(contextArtifact).toBeDefined();
    expect(replayed.contextEnvelopeRef).toBe(contextArtifact?.payloadRef);
    expect(replayed.traceEventIds).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });

  describe("[ADR-0429] asking while recall is still looking", () => {
    const meanwhile = (resting = false, effort?: MessageEffortPort) => {
      const { adapters } = createService();
      const pickHeld = gate();
      const recallOnItsWay = new RecallOnItsWay();
      const judged = new RecallPickJudgment(judging.judge);
      const service = new ContextFormationService({
        memory: adapters.memory,
        pick: {
          resting: () => resting,
          pick: async (asked, signal) => {
            await pickHeld.opened;
            return resting
              ? { memories: new Set(), turns: new Set(), complete: false }
              : judged.pick(asked, signal);
          },
        },
        recallOnItsWay,
        trace: new SessionTraceRecorder({
          trace: adapters.trace,
          artifacts: adapters.runPayloadArtifacts,
          protector: adapters.payloadProtector,
          audit: adapters.audit,
          clock: adapters.clock,
          ids: adapters.ids,
        }),
        artifacts: adapters.runPayloadArtifacts,
        payloads: adapters.payload,
        protector: adapters.payloadProtector,
        clock: adapters.clock,
        ids: adapters.ids,
        ...(effort ? { effort } : {}),
      });
      return { adapters, pickHeld, recallOnItsWay, service };
    };
    const beef = {
      id: "memory-beef",
      contentRef: "payload-beef",
      sourceRef: "message:beef",
      searchTerms: ["beef"],
      dataClassification: "private" as const,
    };

    it("forms the context without waiting for the choice, and hands over what was chosen later", async () => {
      const { adapters, pickHeld, recallOnItsWay, service } = meanwhile();
      await seedMemory(adapters, beef);
      const formed = await service.form(request("user_message"));
      expect(formed.envelope.contextBlocks.some(({ kind }) => kind === "memory")).toBe(false);
      expect(recallOnItsWay.of(RUN_ID)?.arrived).toBe(false);
      pickHeld.open();
      expect(await recallOnItsWay.of(RUN_ID)?.blocks).toMatchObject([
        { kind: "memory", ref: "memory-beef", payloadRef: "payload-beef" },
      ]);
      expect(recallOnItsWay.of(RUN_ID)?.arrived).toBe(true);
      expect(
        (await adapters.trace.readRun(RUN_ID, 0, 10)).map(({ eventType }) => eventType).sort(),
      ).toEqual(["context.formed", "memory.candidates", "memory.query", "memory.selection"]);
    });

    it("REVERSE: hands over nothing when nothing was needed", async () => {
      needed = () => false;
      const { adapters, pickHeld, recallOnItsWay, service } = meanwhile();
      await seedMemory(adapters, beef);
      await service.form(request("user_message"));
      pickHeld.open();
      expect(await recallOnItsWay.of(RUN_ID)?.blocks).toEqual([]);
    });

    it("REVERSE: waits as before when nobody is waiting for an answer, and when choosing is resting", async () => {
      for (const [sourceType, resting] of [
        ["schedule", false],
        ["user_message", true],
      ] as const) {
        const { pickHeld, recallOnItsWay, service, adapters } = meanwhile(resting);
        await seedMemory(adapters, beef);
        pickHeld.open();
        await service.form(request(sourceType));
        expect(recallOnItsWay.of(RUN_ID)).toBeUndefined();
      }
    });

    it("[ADR-0396] still waits to hear how hard to think, as long as the choice is not made", async () => {
      const verdict = gate();
      const { adapters, service } = meanwhile(false, {
        needsMoreThought: async () => {
          await verdict.opened;
          return true;
        },
      });
      await seedMemory(adapters, beef);
      const forming = service.form(request("user_message"));
      verdict.open();
      expect((await forming).envelope.needsMoreThought).toBe(true);
    });
  });

  const recordedEffort = async (adapters: ReturnType<typeof createService>["adapters"]) => {
    const events = await adapters.trace.readRun(RUN_ID, 0, 10);
    const formed = await adapters.payload.get(events.at(-1)?.payloadRef ?? "missing");
    if (!formed) throw new Error("Expected the context.formed payload");
    return (await adapters.payloadProtector.revealForTest(formed)) as { messageEffort?: string };
  };

  it("[ADR-0396] keeps the verdict on a hard message in the frozen context, so a resumed run thinks as hard as it started", async () => {
    const asked: string[] = [];
    const { service } = createService(undefined, {
      needsMoreThought: async ({ runId }) => {
        asked.push(runId);
        return true;
      },
    });
    const formed = await service.form(request("user_message"));
    const replayed = await service.form(request("user_message"));
    expect(formed.envelope.needsMoreThought).toBe(true);
    expect(replayed.envelope.needsMoreThought).toBe(true);
    expect(asked).toEqual([RUN_ID]);
  });

  it.each(["schedule", "external_event"] as const)(
    "[ADR-0396] REVERSE: a run started by %s is not judged",
    async (sourceType) => {
      const needsMoreThought = vi.fn(async () => true);
      const { service } = createService(undefined, { needsMoreThought });
      const formed = await service.form(request(sourceType));
      expect(needsMoreThought).not.toHaveBeenCalled();
      expect(formed.envelope).not.toHaveProperty("needsMoreThought");
    },
  );

  it.each<[string, string, () => Promise<boolean>]>([
    ["a plain message", "as_chosen", async () => false],
    ["a failed judgement", "failed", () => Promise.reject(new Error("HTTP_503"))],
  ])(
    "[ADR-0396] REVERSE: %s keeps the chosen level and is recorded as %s",
    async (_name, recorded, needsMoreThought) => {
      const { adapters, service } = createService(undefined, { needsMoreThought });
      const formed = await service.form(request("user_message"));
      expect(formed.envelope).not.toHaveProperty("needsMoreThought");
      expect((await recordedEffort(adapters)).messageEffort).toBe(recorded);
    },
  );

  it("[ADR-0396] REVERSE: a judgement that has not come back when the memories are ready is dropped, never waited for", async () => {
    let stopped = false;
    const { adapters, service } = createService(undefined, {
      needsMoreThought: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            stopped = true;
            resolve(true);
          });
        }),
    });
    const formed = await service.form(request("user_message"));
    expect(stopped).toBe(true);
    expect((await recordedEffort(adapters)).messageEffort).toBe("late");
    expect(formed.envelope).not.toHaveProperty("needsMoreThought");
  });

  it("places the runtime environment last with a fixed ref and keeps it on replay", async () => {
    const { service } = createService();
    const formed = await service.form({
      ...request("user_message"),
      runtimeEnvironmentRef: "payload-runtime-environment-01",
    });
    expect(formed.envelope.contextBlocks.at(-1)).toEqual({
      kind: "runtime-environment",
      ref: "runtime-environment",
      payloadRef: "payload-runtime-environment-01",
      dataClassification: "private",
    });
    expect(formed.injectedContentRefs).toContain("payload-runtime-environment-01");
    const replayed = await service.form({
      ...request("user_message"),
      runtimeEnvironmentRef: "payload-runtime-environment-01",
    });
    expect(replayed.envelope.contextBlocks).toEqual(formed.envelope.contextBlocks);
    expect(replayed.injectedContentRefs).toContain("payload-runtime-environment-01");
    const withoutEnvironment = await createService().service.form(request("user_message"));
    expect(
      withoutEnvironment.envelope.contextBlocks.some(({ kind }) => kind === "runtime-environment"),
    ).toBe(false);
  });

  it("selects permitted history deterministically and injects the protected answer locale policy", async () => {
    const { adapters, service } = createService();
    const formed = await service.form({
      ...request("user_message"),
      historyCandidates: [
        {
          id: "message-low",
          role: "user",
          payloadRef: "payload-history-low",
          sourceRef: "thread:context:message:low",
          occurredAt: "2026-08-25T00:00:01.000Z",
          dataClassification: "private",
          relevanceScore: 0.2,
        },
        {
          id: "message-restricted",
          role: "assistant",
          payloadRef: "payload-history-restricted",
          sourceRef: "thread:context:message:restricted",
          occurredAt: "2026-08-25T00:00:02.000Z",
          dataClassification: "restricted",
          relevanceScore: 1,
        },
        {
          id: "message-high-newer",
          role: "assistant",
          payloadRef: "payload-history-high-newer",
          sourceRef: "thread:context:message:high-newer",
          occurredAt: "2026-08-25T00:00:04.000Z",
          dataClassification: "private",
          relevanceScore: 0.9,
        },
        {
          id: "message-high-older",
          role: "user",
          payloadRef: "payload-history-high-older",
          sourceRef: "thread:context:message:high-older",
          occurredAt: "2026-08-25T00:00:03.000Z",
          dataClassification: "private",
          relevanceScore: 0.8,
        },
      ],
      maxThreadMessages: 2,
      answerLocalePolicy: {
        ref: "policy-answer-locale-ja",
        payloadRef: "payload-policy-answer-locale-ja",
        locale: "ja",
      },
    });

    expect(formed.answerLocale).toBe("ja");
    expect(formed.injectedContentRefs.slice(0, 4)).toEqual([
      "payload-history-high-older",
      "payload-history-high-newer",
      "payload-trigger-user_message",
      "payload-policy-owner-01",
    ]);
    expect(formed.injectedContentRefs).toContain("payload-policy-answer-locale-ja");

    const events = await adapters.trace.readRun(RUN_ID, 0, 10);
    const finalPayload = await adapters.payload.get(events.at(-1)?.payloadRef ?? "missing");
    if (!finalPayload) throw new Error("Expected protected context payload");
    await expect(adapters.payloadProtector.revealForTest(finalPayload)).resolves.toMatchObject({
      answerLocalePolicy: { locale: "ja", ref: "policy-answer-locale-ja" },
      threadHistory: {
        selected: [
          { id: "message-high-older", sourceRef: "thread:context:message:high-older" },
          { id: "message-high-newer", sourceRef: "thread:context:message:high-newer" },
        ],
        candidateCount: 4,
        excludedByReason: {
          history_selection_limit_reached: 1,
          classification_exceeds_context: 1,
        },
      },
    });
  });

  it("selects relevant permitted memories with provenance and traces each formation phase", async () => {
    const { adapters, service } = createService();
    await seedMemory(adapters, {
      id: "memory-beef",
      contentRef: "payload-memory-beef",
      sourceRef: "trace-user-preference-beef",
      searchTerms: ["beef", "restaurant"],
      dataClassification: "private",
    });
    await seedMemory(adapters, {
      id: "memory-dinner",
      contentRef: "payload-memory-dinner",
      sourceRef: "trace-user-dinner",
      searchTerms: ["dinner"],
      dataClassification: "private",
    });
    await seedMemory(adapters, {
      id: "memory-restricted",
      contentRef: "payload-memory-restricted",
      sourceRef: "trace-restricted-profile",
      searchTerms: ["beef", "dinner"],
      dataClassification: "restricted",
    });
    await seedMemory(adapters, {
      id: "memory-unrelated",
      contentRef: "payload-memory-sushi",
      sourceRef: "trace-user-preference-sushi",
      searchTerms: ["sushi"],
      dataClassification: "private",
    });

    needed = (item) => !item.includes("sushi");
    const formed = await service.form(request("user_message"));
    expect(formed.candidates.map(({ id }) => id)).toEqual([
      "memory-restricted",
      "memory-beef",
      "memory-dinner",
      "memory-unrelated",
    ]);
    expect(JSON.stringify(judging.asked)).not.toContain("beef dinner");
    expect(formed.selected.map(({ id }) => id)).toEqual(["memory-beef", "memory-dinner"]);
    expect(formed.injectedContentRefs).toEqual([
      "payload-thread-message-01",
      "payload-trigger-user_message",
      "payload-policy-owner-01",
      "payload-memory-beef",
      "payload-memory-dinner",
      "payload-capability-summary-01",
    ]);

    const events = await adapters.trace.readRun(RUN_ID, 0, 10);
    expect(events.map(({ eventType }) => eventType)).toEqual([
      "memory.query",
      "memory.candidates",
      "memory.selection",
      "context.formed",
    ]);
    expect(events.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4]);
    expect(events[1]?.parentEventId).toBe(events[0]?.id);
    expect(events[2]?.parentEventId).toBe(events[1]?.id);
    expect(events[3]?.parentEventId).toBe(events[2]?.id);

    const candidatesPayload = await adapters.payload.get(events[1]?.payloadRef ?? "missing");
    const selectionPayload = await adapters.payload.get(events[2]?.payloadRef ?? "missing");
    const finalPayload = await adapters.payload.get(events[3]?.payloadRef ?? "missing");
    if (!candidatesPayload || !selectionPayload || !finalPayload) {
      throw new Error("Expected protected context Trace payloads");
    }
    await expect(adapters.payloadProtector.revealForTest(candidatesPayload)).resolves.toMatchObject(
      {
        candidates: [
          { id: "memory-restricted", sourceRef: "trace-restricted-profile" },
          { id: "memory-beef", sourceRef: "trace-user-preference-beef" },
          { id: "memory-dinner", sourceRef: "trace-user-dinner" },
          { id: "memory-unrelated", sourceRef: "trace-user-preference-sushi" },
        ],
      },
    );
    await expect(adapters.payloadProtector.revealForTest(selectionPayload)).resolves.toMatchObject({
      selected: [
        { id: "memory-beef", reasonCode: "needed_and_classification_allowed" },
        { id: "memory-dinner", reasonCode: "needed_and_classification_allowed" },
      ],
      excluded: [
        { id: "memory-restricted", reasonCode: "classification_exceeds_context" },
        { id: "memory-unrelated", reasonCode: "not_needed" },
      ],
      complete: true,
    });
    await expect(adapters.payloadProtector.revealForTest(finalPayload)).resolves.toMatchObject({
      trigger: { sourceType: "user_message" },
      selectedMemories: [
        { id: "memory-beef", contentRef: "payload-memory-beef" },
        { id: "memory-dinner", contentRef: "payload-memory-dinner" },
      ],
    });
    const formedPayload = await adapters.payloadProtector.revealForTest(finalPayload);
    expect(formedPayload).not.toHaveProperty("injectedContentRefs");
    expect(formedPayload).not.toHaveProperty("capabilities");
    expect(formedPayload).not.toHaveProperty("policies");
    expect(formedPayload).not.toHaveProperty("threadHistory.candidates");
    expect(formedPayload).not.toHaveProperty("threadHistory.excluded");
  });

  it("[自动原话] brings the recalled old conversations after the memories, records which ones in the trace, and answers without them when recall fails", async () => {
    const recalled = {
      payloadRef: "payload-conversation-recall-01",
      dataClassification: "private" as const,
      turns: [
        {
          conversationId: "thread-books",
          sequence: 3,
          day: "2026-08-20",
          startedAt: "2026-08-20T01:00:00.000Z",
          preview: "推荐一本科幻小说",
        },
      ],
    };
    const searched: (string | undefined)[] = [];
    const adapters = createReferenceAdapterSet({ scope: { ownerId: OWNER_ID, agentId: AGENT_ID } });
    const trace = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    await seedMemory(adapters, {
      id: "memory-beef",
      contentRef: "payload-memory-beef",
      sourceRef: "trace-user-preference-beef",
      searchTerms: ["beef"],
      dataClassification: "private",
    });
    const dependencies = {
      memory: adapters.memory,
      pick: new RecallPickJudgment(judging.judge),
      trace,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
    };
    const conversations = foundConversations(recalled);
    const formed = await new ContextFormationService({
      ...dependencies,
      memory: {
        ...adapters.memory,
        search: async (input) => {
          searched.push(input.queryText);
          return adapters.memory.search(input);
        },
      },
      conversations,
    }).form({ ...request("user_message"), memoryQueryText: "周四家长会" });
    expect(searched).toEqual(["周四家长会", "周四家长会"]);
    expect(conversations.attached).toEqual([{ needed: ["turn-books"], complete: true }]);
    expect(conversations.requests).toEqual([
      expect.objectContaining({
        queryText: "周四家长会",
        threadId: THREAD_ID,
        threadInContextSince: null,
        queryRef: "payload-memory-query-01",
        runId: RUN_ID,
      }),
    ]);
    expect(formed.envelope.contextBlocks.map(({ kind }) => kind)).toEqual([
      "memory",
      "conversation-recall",
      "capability-summary",
    ]);
    expect(formed.envelope.contextBlocks[1]).toEqual({
      kind: "conversation-recall",
      ref: "conversation-recall",
      payloadRef: "payload-conversation-recall-01",
      dataClassification: "private",
    });
    expect(formed.injectedContentRefs).toContain("payload-conversation-recall-01");
    const events = await adapters.trace.readRun(RUN_ID, 0, 10);
    const final = await adapters.payload.get(events.at(-1)?.payloadRef ?? "missing");
    if (!final) throw new Error("Expected the context.formed payload");
    await expect(adapters.payloadProtector.revealForTest(final)).resolves.toMatchObject({
      conversationRecall: { payloadRef: recalled.payloadRef },
    });
    await expect(adapters.payloadProtector.revealForTest(final)).resolves.not.toHaveProperty(
      "conversationRecall.turns",
    );

    const failed = await new ContextFormationService({
      ...dependencies,
      conversations: {
        find: async () => {
          throw new Error("conversation index unavailable");
        },
      },
    }).form({ ...request("user_message"), runId: createRunId("run-context-recall-failed") });
    expect(failed.envelope.contextBlocks.map(({ kind }) => kind)).toEqual([
      "memory",
      "capability-summary",
    ]);

    const restricted = await new ContextFormationService({
      ...dependencies,
      conversations: foundConversations({ ...recalled, dataClassification: "restricted" }),
    }).form({ ...request("user_message"), runId: createRunId("run-context-recall-restricted") });
    expect(
      restricted.envelope.contextBlocks.some(({ kind }) => kind === "conversation-recall"),
    ).toBe(false);
  });

  it("[自动原话] in the one main conversation, lets recall reach this conversation's words that compaction left out, and REVERSE keeps the whole conversation out before any compaction", async () => {
    const adapters = createReferenceAdapterSet({ scope: { ownerId: OWNER_ID, agentId: AGENT_ID } });
    const trace = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    const history = new RuntimeHistoryService({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      clock: adapters.clock,
      ids: adapters.ids,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
    });
    const kept = Date.parse("2026-11-20T03:00:00.000Z");
    const compacted = await history.save({
      runId: RUN_ID,
      dataClassification: "private",
      messages: [
        {
          role: "compactionSummary",
          summary: "earlier talk",
          tokensBefore: 90_000,
          timestamp: kept - 1000,
        },
        { role: "user", content: "kept words", timestamp: kept },
      ],
    });
    const whole = await history.save({
      runId: RUN_ID,
      dataClassification: "private",
      messages: [{ role: "user", content: "all words", timestamp: kept }],
    });
    const formWith = async (reference: typeof compacted, runId: string) => {
      const requests: { threadInContextSince: string | null }[] = [];
      await new ContextFormationService({
        memory: adapters.memory,
        trace,
        artifacts: adapters.runPayloadArtifacts,
        payloads: adapters.payload,
        protector: adapters.payloadProtector,
        clock: adapters.clock,
        ids: adapters.ids,
        runtimeHistoryKeptSince: historyKeptSince,
        threads: {
          readContextSnapshot: async () => ({
            thread: {} as never,
            messages: [],
            runStates: [],
            runtimeHistory: { reference, runState: { runId: RUN_ID, status: "running" } },
            sourceWatermark: null,
            setAsides: [],
            lateResults: [],
          }),
        },
        conversations: {
          find: async (input) => {
            requests.push(input);
            return undefined;
          },
        },
      }).form({ ...request("user_message"), runId: createRunId(runId) });
      return requests.map(({ threadInContextSince }) => threadInContextSince);
    };
    expect(await formWith(compacted, "run-context-compacted")).toEqual([
      "2026-11-20T03:00:00.000Z",
    ]);
    expect(await formWith(whole, "run-context-whole")).toEqual([null]);
  });

  it("[自动原话] reads this conversation's saved history and looks for old conversations while memory search is still running", async () => {
    const adapters = createReferenceAdapterSet({ scope: { ownerId: OWNER_ID, agentId: AGENT_ID } });
    const trace = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    const reference = await new RuntimeHistoryService({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      clock: adapters.clock,
      ids: adapters.ids,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
    }).save({
      runId: RUN_ID,
      dataClassification: "private",
      messages: [
        { role: "user", content: "all words", timestamp: Date.parse("2026-11-20T03:00:00.000Z") },
      ],
    });
    const steps: string[] = [];
    let recallStarted = () => {};
    const recallSeen = new Promise<void>((resolve) => {
      recallStarted = resolve;
    });
    await new ContextFormationService({
      memory: {
        search: async (input) => {
          steps.push("search.started");
          await Promise.race([recallSeen, new Promise((resolve) => setTimeout(resolve, 300))]);
          steps.push("search.finished");
          return adapters.memory.search(input);
        },
      },
      trace,
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
      runtimeHistoryKeptSince: (messages) => {
        steps.push("history.read");
        return historyKeptSince(messages);
      },
      threads: {
        readContextSnapshot: async () => ({
          thread: {} as never,
          messages: [],
          runStates: [],
          runtimeHistory: { reference, runState: { runId: RUN_ID, status: "running" } },
          sourceWatermark: null,
          setAsides: [],
          lateResults: [],
        }),
      },
      conversations: {
        find: async () => {
          steps.push("recall.started");
          recallStarted();
          return undefined;
        },
      },
      profile: { compose: async () => ({ blocks: [], memoryIds: [], unlisted: [] }) },
    }).form({ ...request("user_message"), runId: createRunId("run-context-recall-overlap") });
    expect(steps).toEqual(["search.started", "history.read", "recall.started", "search.finished"]);
  });

  it("项目的统筹：不带记忆、常备档案和以前的对话，也不去找；反向：别的对话照旧带", async () => {
    const recall = foundConversations({
      payloadRef: "payload-conversation-recall-01",
      dataClassification: "private",
      turns: [],
    });
    const { adapters } = createService();
    await seedMemory(adapters, {
      id: "memory-beef",
      contentRef: "payload-memory-beef",
      sourceRef: "trace-memory-beef",
      searchTerms: ["beef"],
      dataClassification: "private",
    });
    const compose = vi.fn(async () => ({ blocks: [], memoryIds: [], unlisted: [] }));
    const search = vi.fn((input: Parameters<typeof adapters.memory.search>[0]) =>
      adapters.memory.search(input),
    );
    const service = new ContextFormationService({
      memory: { search },
      pick: new RecallPickJudgment(judging.judge),
      trace: new SessionTraceRecorder({
        trace: adapters.trace,
        artifacts: adapters.runPayloadArtifacts,
        protector: adapters.payloadProtector,
        audit: adapters.audit,
        clock: adapters.clock,
        ids: adapters.ids,
      }),
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
      conversations: recall,
      profile: { compose },
    });
    const formed = await service.form({
      ...request("external_event"),
      runId: createRunId("run-coordinator"),
      ownThreadOnly: true,
    });
    expect(formed.selected).toEqual([]);
    expect([compose, search].map(({ mock }) => mock.calls.length)).toEqual([0, 0]);
    expect(recall.requests).toEqual([]);
    await service.form({ ...request("external_event"), runId: createRunId("run-other") });
    expect([compose, search].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
    expect(recall.requests).toHaveLength(1);
  });

  it("[ADR-0286] brings every memory the judge says is needed, with no count cap, and leaves out unrelated ones", async () => {
    needed = (item) => !item.includes("piano");
    const written: DecisionLedgerWrite[] = [];
    const { adapters, service } = createService({
      append: async (write) => {
        written.push(write);
      },
    });
    const related = Array.from({ length: 7 }, (_, index) => `memory-beef-${index}`);
    for (const id of [...related, "memory-piano"])
      await seedMemory(adapters, {
        id,
        contentRef: `payload-${id}`,
        sourceRef: `trace-${id}`,
        searchTerms: [id === "memory-piano" ? "piano" : "beef"],
        dataClassification: "private",
      });
    const formed = await service.form(request("user_message"));
    expect(formed.selected.map(({ id }) => id).sort()).toEqual([...related].sort());
    expect(written).toEqual([]);
  });

  it("writes no ledger row when nothing was cut or only classification excluded a memory", async () => {
    const written: DecisionLedgerWrite[] = [];
    const { adapters, service } = createService({
      append: async (write) => {
        written.push(write);
      },
    });
    await seedMemory(adapters, {
      id: "memory-beef",
      contentRef: "payload-memory-beef",
      sourceRef: "trace-beef",
      searchTerms: ["beef"],
      dataClassification: "private",
    });
    await seedMemory(adapters, {
      id: "memory-restricted",
      contentRef: "payload-memory-restricted",
      sourceRef: "trace-restricted",
      searchTerms: ["beef"],
      dataClassification: "restricted",
    });
    const formed = await service.form(request("user_message"));
    expect(formed.selected.map(({ id }) => id)).toEqual(["memory-beef"]);
    expect(written).toEqual([]);
  });

  it.each(["user_message", "schedule", "external_event"] as const)(
    "routes %s through the same context-formation pipeline",
    async (sourceType) => {
      const { adapters, service } = createService();
      await seedMemory(adapters, {
        id: `memory-${sourceType}`,
        contentRef: `payload-memory-${sourceType}`,
        sourceRef: `trace-memory-${sourceType}`,
        searchTerms: ["beef"],
        dataClassification: "private",
      });

      const formed = await service.form(request(sourceType));
      expect(formed.triggerSourceType).toBe(sourceType);
      expect(formed.selected.map(({ id }) => id)).toEqual([`memory-${sourceType}`]);
      expect(
        (await adapters.trace.readRun(RUN_ID, 0, 10)).map(({ eventType }) => eventType),
      ).toEqual(["memory.query", "memory.candidates", "memory.selection", "context.formed"]);
    },
  );
});

describe("[ADR-0412] only what the main model cannot already see is picked and brought", () => {
  const recalled = {
    payloadRef: "payload-conversation-recall-picked",
    dataClassification: "private" as const,
    turns: [],
  };

  async function formation(options: {
    readonly listed: readonly string[];
    readonly unlisted: readonly string[];
    readonly conversations?: ReturnType<typeof foundConversations>;
    readonly withoutJudge?: boolean;
    readonly beforeTrace?: (eventType: string) => Promise<void>;
  }) {
    const { adapters } = createService();
    const shown: string[][] = [];
    for (const id of [...options.listed, ...options.unlisted])
      await seedMemory(adapters, {
        id,
        contentRef: `payload-${id}`,
        sourceRef: `trace-${id}`,
        searchTerms: ["beef", id],
        dataClassification: "private",
      });
    const search = vi.spyOn(adapters.memory, "search");
    const recorder = new SessionTraceRecorder({
      trace: adapters.trace,
      artifacts: adapters.runPayloadArtifacts,
      protector: adapters.payloadProtector,
      audit: adapters.audit,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    const service = new ContextFormationService({
      memory: adapters.memory,
      ...(options.withoutJudge ? {} : { pick: new RecallPickJudgment(judging.judge) }),
      ...(options.conversations ? { conversations: options.conversations } : {}),
      memoriesShown: async (_request, memoryIds) => {
        shown.push([...memoryIds]);
      },
      profile: {
        compose: async () => ({
          blocks: [
            {
              kind: "memory-snapshot",
              ref: "memory-snapshot:agent",
              payloadRef: "payload-snapshot",
              dataClassification: "private",
              memoryIds: options.listed.map((id) => id as never),
            },
          ],
          memoryIds: options.listed.map((id) => id as never),
          unlisted: options.unlisted.map((id) => id as never),
        }),
      },
      trace: Object.assign(Object.create(recorder) as SessionTraceRecorder, {
        record: async (event: Parameters<SessionTraceRecorder["record"]>[0]) => {
          await options.beforeTrace?.(event.eventType);
          return recorder.record(event);
        },
      }),
      artifacts: adapters.runPayloadArtifacts,
      payloads: adapters.payload,
      protector: adapters.payloadProtector,
      clock: adapters.clock,
      ids: adapters.ids,
    });
    return { adapters, service, search, shown };
  }

  it("[ADR-0412-D1] never brings a memory again that is already in the list, asks nothing about it, and still marks the related ones as seen", async () => {
    const { service, search, shown } = await formation({ listed: ["memory-beef"], unlisted: [] });

    const formed = await service.form(request("user_message"));

    expect(formed.envelope.contextBlocks.map(({ kind }) => kind)).toEqual([
      "memory-snapshot",
      "capability-summary",
    ]);
    expect(judging.asked).toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([["memory-beef"]]);
  });

  it("[ADR-0412-D3] judges the memories the list has no room for together with the old conversations, and brings only the needed ones", async () => {
    needed = (item) => item.includes("memory-knee") || item.includes("三体");
    const conversations = foundConversations(recalled);
    const { service, shown } = await formation({
      listed: ["memory-beef"],
      unlisted: ["memory-knee", "memory-tea"],
      conversations,
    });

    const formed = await service.form(request("user_message"));

    expect(judging.asked).toHaveLength(1);
    expect(formed.candidates.map(({ id }) => id)).toEqual(["memory-knee", "memory-tea"]);
    expect(formed.selected.map(({ id }) => id)).toEqual(["memory-knee"]);
    expect(formed.envelope.contextBlocks.map(({ kind }) => kind)).toEqual([
      "memory-snapshot",
      "memory",
      "conversation-recall",
      "capability-summary",
    ]);
    expect(shown).toEqual([["memory-beef", "memory-knee"]]);
  });

  it("[ADR-0412-D2] shows the judge the round just before, so a short follow-up can be understood", async () => {
    const conversations = foundConversations(recalled);
    const { adapters, service } = await formation({ listed: [], unlisted: [], conversations });
    const said = [
      ["user", "小林最近怎么样"],
      ["assistant", "小林上周升职了。"],
      ["user", "阿健呢"],
      ["assistant", "阿健在准备考试。"],
    ] as const;
    for (const [index, [, text]] of said.entries())
      await putText(adapters, `payload-said-${index}`, text);

    await service.form({
      ...request("user_message"),
      memoryQueryText: "那他呢",
      threadMessages: said.map(([role], index) => ({
        id: `message-said-${index}`,
        role,
        payloadRef: `payload-said-${index}`,
        occurredAt: `2026-08-24T00:00:0${index}.000Z`,
      })),
    });

    expect(judging.asked[0]?.data).toMatchObject({
      said: "那他呢",
      before: [{ 用户说: "阿健呢" }, { Himawari说: "阿健在准备考试。" }],
    });
  });

  it("[I-261229-z7fb] looks for memories while the question is being recorded, and fetches what was picked while the choice is being recorded", async () => {
    needed = () => true;
    const found = foundConversations(recalled);
    const searching = gate();
    const attaching = gate();
    const { adapters, service } = await formation({
      listed: [],
      unlisted: ["memory-knee"],
      conversations: {
        ...found,
        find: async (request) => {
          searching.open();
          const hits = await found.find(request);
          return {
            ...hits,
            attach: async (...picked) => {
              attaching.open();
              return hits.attach(...picked);
            },
          };
        },
      },
      beforeTrace: async (eventType) => {
        if (eventType === "memory.query") await searching.opened;
        if (eventType === "memory.selection") await attaching.opened;
      },
    });

    await service.form(request("user_message"));

    expect((await adapters.trace.readRun(RUN_ID, 0, 10)).map(({ eventType }) => eventType)).toEqual(
      ["memory.query", "memory.candidates", "memory.selection", "context.formed"],
    );
  });

  it("REVERSE: brings no old conversation when none is needed", async () => {
    needed = () => false;
    const conversations = foundConversations(recalled);
    const { service } = await formation({ listed: [], unlisted: [], conversations });

    const formed = await service.form({ ...request("user_message"), memoryQueryText: "好的" });

    expect(conversations.attached).toEqual([{ needed: [], complete: true }]);
    expect(formed.envelope.contextBlocks.map(({ kind }) => kind)).not.toContain(
      "conversation-recall",
    );
  });

  it("[ADR-0412-D4] says the old conversations were not looked through when there is no judge to ask", async () => {
    const conversations = foundConversations(recalled);
    const { service } = await formation({
      listed: [],
      unlisted: ["memory-knee"],
      conversations,
      withoutJudge: true,
    });

    const formed = await service.form(request("user_message"));

    expect(conversations.attached).toEqual([{ needed: [], complete: false }]);
    expect(formed.selected).toEqual([]);
  });
});
