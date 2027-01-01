import { createHash } from "node:crypto";
import {
  ContextFormationService,
  OwnerProfileService,
  RecallOnItsWay,
  RecallPickAhead,
  type RunPayloadArtifactPort,
  RuntimeHistoryService,
  type SessionTraceRecorder,
} from "@himawari-agent/application";
import { historyKeptSince } from "@himawari-agent/runtime-pi";
import { markRecalledExternalRecords } from "./context-external-content.js";
import { putPayloadOnce } from "./payload-once.js";
import type { ProductionRecallCitations } from "./production-recall-citations.js";
import { currentRunId } from "./production-run-timing.js";
import type { RunContext } from "./run-context.js";

export interface ContextFormationNeeds {
  readonly artifacts: RunPayloadArtifactPort;
  readonly recallCitations: ProductionRecallCitations;
  readonly trace: SessionTraceRecorder;
}

export function createContextFormation(
  running: RunContext,
  { artifacts, recallCitations, trace }: ContextFormationNeeds,
) {
  const { options, repository, payloads, protector, ownerId, agentId, clock, ids, timings } =
    running;
  const externalContent = options.externalContent;
  const recallPick = options.recallPick;
  const profileText = new Map<string, string>();
  const preferences = repository.ownerPreferences();
  const profile = new OwnerProfileService({
    state: repository.productMemoryState(),
    pins: repository.memoryBook(),
    ownerName: async (scope) => (await preferences.read(scope)).name,
    readText: async (record) => {
      const cached = profileText.get(record.contentRef);
      if (cached !== undefined) return cached;
      const payload = await payloads.get(record.contentRef);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({ ownerId, agentId, payload }),
      );
      if (profileText.size >= 2000) profileText.clear();
      profileText.set(record.contentRef, text);
      return text;
    },
    storeText: (input) =>
      putPayloadOnce(payloads, input.ref, () =>
        protector.protect({
          ownerId: input.ownerId,
          agentId: input.agentId,
          ref: input.ref,
          contentType: "text/plain",
          dataClassification: input.dataClassification,
          plaintext: new TextEncoder().encode(input.text),
          createdAt: clock.now(),
        }),
      ),
    digest: (text) => createHash("sha256").update(text).digest("hex"),
    reminders: repository.memoryReminders(),
    conversations: repository.conversationTurns(),
    ...(options.memorySnapshotCharacters
      ? { snapshotCharacterBudget: options.memorySnapshotCharacters }
      : {}),
    timeZone: options.timeZone,
  });
  const history = new RuntimeHistoryService({
    ownerId,
    agentId,
    clock,
    ids,
    artifacts,
    payloads,
    protector,
  });
  const recallOnItsWay = new RecallOnItsWay();
  const { searchMemoriesAhead } = options;
  const pickAhead =
    recallPick && searchMemoriesAhead
      ? new RecallPickAhead({
          ownerId,
          agentId,
          pick: recallPick,
          profile,
          searchMemories: searchMemoriesAhead,
          ...(options.conversationRecall ? { conversations: options.conversationRecall } : {}),
          threads: repository.threadRepository(),
          readText: async (ref) => {
            const payload = await payloads.get(ref);
            if (!payload?.contentType.startsWith("text/")) return undefined;
            return new TextDecoder().decode(
              await protector.unprotect({ ownerId, agentId, payload }),
            );
          },
          clock,
          deadlineMs: options.configuration.deadlines.providerRequestMs,
        })
      : undefined;
  const context = timings.methods(
    new ContextFormationService({
      recallOnItsWay,
      history,
      profile,
      ...(options.messageEffort ? { effort: options.messageEffort } : {}),
      memory: {
        search: (request) =>
          timings.measure(request.runId, "memory.search", () => options.memory.search(request)),
      },
      ...(recallPick
        ? { pick: timings.methods(recallPick, { pick: "recall.pick" }, currentRunId) }
        : {}),
      ...(pickAhead ? { pickedAhead: pickAhead } : {}),
      ...(externalContent
        ? {
            memoriesShown: async (request, memoryIds) => {
              await markRecalledExternalRecords({
                marker: externalContent,
                state: repository.productMemoryState(),
                runId: request.runId,
                ownerId: request.ownerId,
                agentId: request.agentId,
                memoryIds,
              });
            },
          }
        : {}),
      ...(options.conversationRecall
        ? {
            conversations: recallCitations.conversations(
              timings.methods(options.conversationRecall, { find: "recall.find" }),
            ),
            runtimeHistoryKeptSince: historyKeptSince,
          }
        : {}),
      trace,
      artifacts,
      payloads,
      protector,
      clock,
      ids,
      threads: repository.threadRepository(),
      ledger: repository.decisionLedger(),
    }),
    { form: "context.form" },
  );
  return { recallOnItsWay, history, externalContent, context, pickAhead };
}
