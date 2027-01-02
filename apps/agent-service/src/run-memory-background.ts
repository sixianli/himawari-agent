import type { ModelBudgetPort } from "@himawari-agent/application";
import {
  type MemoryModelCall,
  MemoryModelNotChargedError,
  memoryModelErrorCode,
} from "./memory-model-call.js";
import { watchModelCharge } from "./model-charge-watch.js";
import type { ModelJob } from "./model-jobs.js";
import {
  DEFAULT_MEMORY_BACKGROUND_SETTINGS,
  type MemoryBackgroundWork,
  type MemoryWorkRequest,
  type MemoryWorkScope,
  ProductionMemoryBackground,
} from "./production-memory-background.js";
import { MemoryBackgroundMonitor } from "./production-memory-background-status.js";
import { memoryBatchAdmission } from "./production-memory-batch-admission.js";
import { ProductionMemoryCascade } from "./production-memory-cascade.js";
import { ProductionMemoryDream } from "./production-memory-dream.js";
import { ProductionMemoryEpisodes } from "./production-memory-episodes.js";
import type { RunContext } from "./run-context.js";

export interface MemoryBackgroundNeeds {
  readonly memoryBudget: ModelBudgetPort;
  readonly claimant: () => string;
  readonly memoryBackgroundContext: (
    latest: MemoryWorkRequest | undefined,
  ) => Promise<MemoryWorkRequest | undefined>;
}

export function createMemoryBackground(
  running: RunContext,
  { memoryBudget, claimant, memoryBackgroundContext }: MemoryBackgroundNeeds,
) {
  const { repository, payloads, protector, clock, runningService, options, ownerId, agentId } =
    running;
  const memoryCaptureOptions = options.memoryCapture;
  const memoryBatchStore = repository.memoryChangeBatches();
  async function backgroundMemoryGeneration(
    request: MemoryWorkRequest,
    prompt: string,
    purpose: string,
    call: MemoryModelCall,
  ): Promise<string> {
    if (!memoryCaptureOptions) throw new Error("MEMORY_CAPTURE_MODEL_UNAVAILABLE");
    if (!call.batchId) throw new Error("MEMORY_BATCH_REQUIRED");
    const watch = watchModelCharge(
      memoryBatchAdmission(
        {
          ownerId,
          agentId,
          budget: memoryBudget,
          assertActive: () => runningService.assertActive(),
          now: () => clock.now(),
        },
        { batchId: call.batchId, claimedBy: claimant() },
      ),
    );
    try {
      return await memoryCaptureOptions.generate(request, prompt, watch.gate, purpose, call);
    } catch (error) {
      if (!watch.charged()) throw new MemoryModelNotChargedError(error);
      throw error;
    }
  }
  const memoryEpisodeOptions = memoryCaptureOptions?.episodes;
  const memoryEpisodes = memoryEpisodeOptions
    ? new ProductionMemoryEpisodes({
        service: memoryEpisodeOptions.service,
        ...(memoryEpisodeOptions.turns ? { turns: memoryEpisodeOptions.turns } : {}),
        threads: repository.threadRepository(),
        payloads,
        protector,
        store: memoryBatchStore,
        clock,
        assertActive: () => runningService.assertActive(),
        claimant,
        generate: (request, prompt, purpose, call) =>
          backgroundMemoryGeneration(request, prompt, purpose, call),
        ...(memoryEpisodeOptions.embedWithin
          ? { embedWithin: memoryEpisodeOptions.embedWithin }
          : {}),
        onFailure: memoryEpisodeOptions.onFailure,
      })
    : undefined;
  const dreamOptions = memoryCaptureOptions?.dream;
  const memoryDream =
    memoryCaptureOptions && dreamOptions
      ? new ProductionMemoryDream({
          ...dreamOptions,
          store: memoryBatchStore,
          state: repository.productMemoryState(),
          book: repository.memoryBook(),
          timeZone: memoryCaptureOptions.timeZone,
          payloads,
          protector,
          clock,
          assertActive: () => runningService.assertActive(),
          claimant,
          externalTag: () => options.egress.externalTag(),
          generate: (request, prompt, call) =>
            backgroundMemoryGeneration(request, prompt, "memory-consolidation", call),
        })
      : undefined;
  const cascadeOptions = memoryCaptureOptions?.cascade;
  const memoryCascade =
    memoryCaptureOptions && cascadeOptions
      ? new ProductionMemoryCascade({
          ...cascadeOptions,
          store: memoryBatchStore,
          state: repository.productMemoryState(),
          book: repository.memoryBook(),
          timeZone: memoryCaptureOptions.timeZone,
          payloads,
          protector,
          clock,
          assertActive: () => runningService.assertActive(),
          claimant,
          externalTag: () => options.egress.externalTag(),
          generate: (request, prompt, call) =>
            backgroundMemoryGeneration(request, prompt, "memory-consolidation", call),
        })
      : undefined;
  const memoryPaused = () =>
    repository
      .memoryBook()
      .readSettings({ ownerId, agentId })
      .then(({ capturePaused }) => capturePaused);
  const examHold = (job: ModelJob) => {
    const held = memoryCaptureOptions?.held;
    return held ? { held: () => held(job) } : {};
  };
  const memoryWork: MemoryBackgroundWork[] = [
    ...(memoryEpisodes
      ? [
          {
            name: "memory-episode",
            run: (request: MemoryWorkRequest) => memoryEpisodes.runDue(request),
            backlog: (scope: MemoryWorkScope) => memoryEpisodes.backlog(scope),
            stop: () => memoryEpisodes.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
    ...(memoryDream
      ? [
          {
            name: "memory-dream",
            ...examHold("memory-dream"),
            run: (request: MemoryWorkRequest) => memoryDream.runDue(request),
            backlog: (scope: MemoryWorkScope) => memoryDream.backlog(scope),
            stop: () => memoryDream.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
    ...(memoryCascade
      ? [
          {
            name: "memory-cascade",
            ...examHold("memory-cascade"),
            run: (request: MemoryWorkRequest) => memoryCascade.runPending(request),
            backlog: async (scope: MemoryWorkScope) => {
              const pending = await memoryBatchStore.cascadeBacklog(scope);
              return { kind: "queue", ...pending, more: false } as const;
            },
            stop: () => memoryCascade.stop(),
          } satisfies MemoryBackgroundWork,
        ]
      : []),
  ];
  const memoryBackground =
    memoryCaptureOptions && memoryWork.length > 0
      ? new ProductionMemoryBackground({
          work: memoryWork,
          settings: () =>
            memoryCaptureOptions.background?.settings() ?? DEFAULT_MEMORY_BACKGROUND_SETTINGS,
          clock,
          paused: memoryPaused,
          context: (latest) => memoryBackgroundContext(latest),
          onFailure: (name, error) => memoryCaptureOptions.onBackgroundFailure?.(name, error),
          onHold: (name, held) => memoryCaptureOptions.onBackgroundHold?.(name, held),
          ...(options.modelOutage ? { model: options.modelOutage } : {}),
          describeFailure: (error) => ({
            code: memoryModelErrorCode(error),
            charged: !(error instanceof MemoryModelNotChargedError),
          }),
        })
      : undefined;
  const memoryBackgroundStatus =
    memoryBackground && memoryCaptureOptions?.background
      ? new MemoryBackgroundMonitor({
          background: memoryBackground,
          scope: { ownerId, agentId },
          store: memoryBatchStore,
          settings: memoryCaptureOptions.background.settings,
          clock,
          paused: memoryPaused,
          bootedAt: clock.now(),
          observe: (health) => memoryCaptureOptions.background?.observe?.(health),
          ...(memoryCaptureOptions.background.announce
            ? { announce: memoryCaptureOptions.background.announce }
            : {}),
          onFailure: (error) => memoryCaptureOptions.background?.onStatusFailure?.(error),
        })
      : undefined;
  return { memoryBackground, memoryBackgroundStatus };
}
