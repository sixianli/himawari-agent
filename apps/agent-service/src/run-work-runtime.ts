import type {
  AgentRuntimePort,
  ContextProjectionService,
  RuntimeContinuationService,
  RuntimeEvent,
} from "@himawari-agent/application";
import { type PiAgentRuntimeAdapter, RemotePiRuntime } from "@himawari-agent/runtime-pi";
import { MINUTE_MS, PROJECT_PACE, PROJECT_PI_STOP_GRACE_MS } from "./production-run-composition.js";
import type { RunContext } from "./run-context.js";
import type { createRunObservers } from "./run-observers.js";

export interface WorkRuntimeNeeds {
  readonly chatRuntime: PiAgentRuntimeAdapter;
  readonly observedEvents: { onRunEvent: (event: RuntimeEvent) => Promise<void> };
  readonly liveProgress: ReturnType<typeof createRunObservers>["liveProgress"];
  readonly projection: ContextProjectionService;
  readonly continuations: RuntimeContinuationService;
}

export function createWorkRuntime(
  running: RunContext,
  { chatRuntime, observedEvents, liveProgress, projection, continuations }: WorkRuntimeNeeds,
) {
  const { options, clock } = running;
  const pace = options.projectPace ?? PROJECT_PACE;
  const workRuntime: AgentRuntimePort = options.projects
    ? options.projects.runtime(
        chatRuntime,
        new RemotePiRuntime({
          ...observedEvents,
          ...liveProgress,
          remote: (request) =>
            (options.projects as NonNullable<typeof options.projects>).remote(request),
          onToolProgress: (request, progress) =>
            (options.projects as NonNullable<typeof options.projects>).toolProgress(
              request,
              progress,
            ),
          onToolResult: (request, result) =>
            (options.projects as NonNullable<typeof options.projects>).toolResult(request, result),
          projection,
          continuations,
          lastModelResponse: (request) => options.projects?.lastModelResponse(request),
          ...(options.tools.subscribeSteer
            ? { subscribeSteer: options.tools.subscribeSteer.bind(options.tools) }
            : {}),
          carriedNotes: async (runId) => (await options.tools.carriedNotes?.(runId)) ?? [],
          wordsHeard: (runId, refs, at) => options.tools.wordsHeard?.(runId, refs, at),
          wordsHeld: (runId, ref) => options.tools.wordsHeld?.(runId, ref),
          ...(options.onProjectPiFailure ? { onFailure: options.onProjectPiFailure } : {}),
          now: () => clock.now(),
          stopGraceMs: PROJECT_PI_STOP_GRACE_MS,
          pace: {
            quietMs: pace.quietMinutes * MINUTE_MS,
            commandMs: pace.commandMinutes * MINUTE_MS,
          },
        }),
      )
    : chatRuntime;
  const runtime = options.recovery?.runtime(workRuntime, options.tools, projection) ?? workRuntime;
  return runtime;
}
