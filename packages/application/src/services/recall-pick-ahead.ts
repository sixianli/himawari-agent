import type { AgentId, OwnerId, RunId, ThreadId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "../ports/common.js";
import type { MemoryCandidate } from "../ports/intelligence.js";
import type { RecallPick, RecallPickPort, RecallPickRequest } from "../ports/recall-pick.js";
import type { ClockPort } from "../ports/system.js";
import type { ThreadRepositoryPort } from "../ports/threads.js";
import type { ContextConversationRecallPort } from "./context-formation-service.js";
import { classificationRank, modelVisibleCeiling } from "./model-visibility.js";
import type { OwnerProfilePort } from "./owner-profile-service.js";
import {
  recallPickRequest,
  UNLISTED_MEMORY_CANDIDATES,
  unlistedCandidates,
} from "./recall-pick-request.js";

const LAST_ROUND_WITHIN_MESSAGES = 40;

export interface SaidAhead {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly said: string;
  readonly threadInContextSince: string | null;
}

export interface MemorySearchOutsideRun {
  readonly queryText: string;
  readonly limit: number;
  readonly among?: readonly string[];
  readonly dataClassification: DataClassification;
  readonly signal: AbortSignal;
  readonly deadlineAt: string;
}

interface Picking {
  readonly runId: RunId;
  readonly stop: AbortController;
  asked?: { readonly key: string; readonly picked: Promise<RecallPick> };
}

export interface RecallPickAheadOptions {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly pick: RecallPickPort;
  readonly profile: OwnerProfilePort;
  readonly searchMemories: (request: MemorySearchOutsideRun) => Promise<readonly MemoryCandidate[]>;
  readonly conversations?: ContextConversationRecallPort;
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages">;
  readonly readText: (ref: PayloadRef) => Promise<string | undefined>;
  readonly clock: ClockPort;
  readonly deadlineMs: number;
}

export class RecallPickAhead {
  readonly #options: RecallPickAheadOptions;
  #picking: Picking | undefined;

  constructor(options: RecallPickAheadOptions) {
    this.#options = options;
  }

  begin(asked: SaidAhead): void {
    this.drop();
    if (this.#options.pick.resting?.() === true || !asked.said.trim()) return;
    const picking: Picking = { runId: asked.runId, stop: new AbortController() };
    this.#picking = picking;
    void this.#ask(asked, picking).catch(() => undefined);
  }

  drop(): void {
    this.#picking?.stop.abort();
    this.#picking = undefined;
  }

  take(runId: RunId, wanted: RecallPickRequest): Promise<RecallPick> | undefined {
    const picking = this.#picking;
    if (picking?.runId !== runId) return undefined;
    this.#picking = undefined;
    if (picking.asked?.key === JSON.stringify(wanted)) return picking.asked.picked;
    picking.stop.abort();
    return undefined;
  }

  async #ask(asked: SaidAhead, picking: Picking): Promise<void> {
    const { pick } = this.#options;
    const { signal } = picking.stop;
    const request = await this.#request(asked, signal);
    signal.throwIfAborted();
    if (request.memories.length === 0 && request.turns.length === 0) return;
    const picked = pick.pick(request, signal);
    picked.catch(() => undefined);
    picking.asked = { key: JSON.stringify(request), picked };
  }

  async #request(asked: SaidAhead, signal: AbortSignal): Promise<RecallPickRequest> {
    const { ownerId, agentId, profile, searchMemories, conversations, threads, clock, deadlineMs } =
      this.#options;
    const { threadId, runId, said, threadInContextSince } = asked;
    const now = clock.now();
    const within = {
      dataClassification: "private" as const,
      signal,
      deadlineAt: new Date(Date.parse(now) + deadlineMs).toISOString(),
    };
    const ceiling = modelVisibleCeiling();
    const searching = profile
      .compose({ ownerId, agentId, maxClassification: ceiling, now })
      .then(async ({ memoryIds, unlisted }) =>
        unlisted?.length === 0
          ? []
          : unlistedCandidates(
              await searchMemories({
                ...within,
                queryText: said,
                limit: UNLISTED_MEMORY_CANDIDATES,
                ...(unlisted ? { among: unlisted } : {}),
              }),
              memoryIds,
            ),
      );
    const [memories, found, history] = await Promise.all([
      searching,
      conversations?.find({
        ...within,
        ownerId,
        agentId,
        runId,
        threadId,
        threadInContextSince,
        queryRef: "",
        queryText: said,
      }),
      threads
        .read(ownerId, agentId, threadId)
        .then((thread) =>
          threads.listMessages(
            ownerId,
            agentId,
            threadId,
            Math.max(0, (thread?.messageWatermark ?? 0) - LAST_ROUND_WITHIN_MESSAGES),
            LAST_ROUND_WITHIN_MESSAGES,
          ),
        ),
    ]);
    return recallPickRequest({
      said,
      memories: memories.filter(
        ({ dataClassification }) =>
          classificationRank(dataClassification) <= classificationRank(ceiling),
      ),
      turns: found?.turns ?? [],
      history: history.map(({ role, contentRef }) => ({
        role: role === "owner" ? "user" : role === "agent" ? "assistant" : "system",
        payloadRef: contentRef,
      })),
      readText: this.#options.readText,
    });
  }
}
