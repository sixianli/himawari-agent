import type { AgentRuntimePort, RuntimeRequest } from "@himawari-agent/application";

interface BackgroundStart {
  start(request: RuntimeRequest): Promise<void>;
}

interface MemoryBackgroundWake {
  wake(request: RuntimeRequest): void;
}

export interface ProductionTitledRuntimeOptions {
  readonly runtime: AgentRuntimePort;
  readonly prepareQueuedSandboxExecutions?: (request: RuntimeRequest) => Promise<void>;
  readonly titles?: BackgroundStart;
  readonly uploads?: BackgroundStart;
  readonly memoryBackground?: MemoryBackgroundWake;
  readonly beforeCompleted?: (request: RuntimeRequest) => Promise<void>;
}

const ADMISSION_BARRIER_EVENTS = new Set([
  "runtime.completed",
  "runtime.suspended",
  "runtime.handover_paused",
  "runtime.result_unknown",
  "runtime.failed",
  "runtime.cancelled",
]);

export function createProductionTitledRuntime(
  options: ProductionTitledRuntimeOptions,
): AgentRuntimePort {
  const { runtime, titles, memoryBackground } = options;
  const capture = runtime.captureStoppedAnswer;
  return {
    cancel: (runId, reason) => runtime.cancel(runId, reason),
    pauseForHandover: (limitMs) => runtime.pauseForHandover?.(limitMs),
    idleMs: (runId) => runtime.idleMs?.(runId),
    noteRound: (runId, note) => runtime.noteRound?.(runId, note),
    ...(capture ? { captureStoppedAnswer: (runId) => capture.call(runtime, runId) } : {}),
    async *run(request: RuntimeRequest) {
      await options.prepareQueuedSandboxExecutions?.(request);
      const uploadsRecorded = options.uploads?.start(request);
      let requested = false;
      let titleAdmission: Promise<void> | undefined;
      try {
        for await (const event of runtime.run(request)) {
          if (!requested && event.type === "runtime.message" && event.role === "assistant") {
            requested = true;
            titleAdmission = titles?.start(request);
          }
          if (event.type === "runtime.completed" && options.beforeCompleted)
            await options.beforeCompleted(request).catch(() => undefined);
          if (ADMISSION_BARRIER_EVENTS.has(event.type)) {
            await uploadsRecorded;
            await options.uploads?.start(request);
            await titleAdmission;
          }
          yield event;
        }
      } finally {
        memoryBackground?.wake(request);
      }
    },
  };
}
