import {
  ContextProjectionService,
  type RecallOnItsWay,
  type RunCheckpointStore,
  type RunPayloadArtifactPort,
  type RuntimeHistoryService,
  type RuntimeProjectionRequest,
} from "@himawari-agent/application";
import {
  CALL_PICTURE_ORIGIN,
  type ContextExternalContent,
  OWNER_ATTACHMENT_ORIGIN,
} from "./context-external-content.js";
import type { ProductionRecallCitations } from "./production-recall-citations.js";
import type { RunContext } from "./run-context.js";

export interface RunProjectionNeeds {
  readonly recallOnItsWay: RecallOnItsWay;
  readonly history: RuntimeHistoryService;
  readonly checkpoints: RunCheckpointStore;
  readonly artifacts: RunPayloadArtifactPort;
  readonly recallCitations: ProductionRecallCitations;
  readonly externalContent:
    | Pick<ContextExternalContent, "mark" | "markRunSource" | "read">
    | undefined;
}

export function createRunProjection(
  running: RunContext,
  {
    recallOnItsWay,
    history,
    checkpoints,
    artifacts,
    recallCitations,
    externalContent,
  }: RunProjectionNeeds,
) {
  const { timings, ownerId, agentId, repository, payloads, protector, clock, ids, options } =
    running;
  const resolvedProjection = timings.methods(
    new ContextProjectionService({
      recallOnItsWay,
      history,
      ownerId,
      agentId,
      threads: repository.threadRepository(),
      checkpoints,
      payloads,
      artifacts,
      protector,
      clock,
      ids,
      ...(options.namedSkills ? { skills: options.namedSkills } : {}),
    }),
    {
      resolveProjection: "pi.resolve_projection",
      historyMessageRef: "pi.history_message",
      captureHistory: "pi.history_write",
      loadHistory: "pi.history_read",
      captureFinalAnswer: "pi.final_answer",
    },
  );
  const contentProjection: typeof resolvedProjection = Object.assign(
    Object.create(resolvedProjection) as typeof resolvedProjection,
    {
      captureFinalAnswer: (input: Parameters<typeof resolvedProjection.captureFinalAnswer>[0]) =>
        resolvedProjection.captureFinalAnswer({
          ...input,
          text: recallCitations.finalAnswer(input.runId, input.text),
        }),
      captureStoppedAnswer: (input: Parameters<typeof resolvedProjection.captureFinalAnswer>[0]) =>
        resolvedProjection.captureStoppedAnswer({
          ...input,
          text: recallCitations.stoppedAnswer(input.text),
        }),
      resolveProjection: async (request: RuntimeProjectionRequest) => {
        const [resolved, livePicture] = await Promise.all([
          resolvedProjection.resolveProjection(request),
          options.calls?.pictureSaidWith?.(request.runId),
          externalContent?.markRunSource(request.runId),
        ]);
        if (resolved.ownerAttachments)
          await externalContent?.mark(request.runId, OWNER_ATTACHMENT_ORIGIN);
        if (!livePicture) return resolved;
        await externalContent?.mark(request.runId, CALL_PICTURE_ORIGIN);
        return { ...resolved, prompt: { ...resolved.prompt, livePicture } };
      },
    },
  );
  const projection = contentProjection;
  return { contentProjection, resolvedProjection, projection };
}
