import type {
  RuntimeEvent,
  RuntimeHistoryRecovery,
  RuntimeRequest,
  RuntimeSteerNote,
} from "@himawari-agent/application/runtime-port";
import {
  type RemotePi,
  type RemotePiPace,
  RemotePiRuntime,
  type RemotePiToolResult,
} from "@himawari-agent/runtime-pi";

export interface RemotePiBench {
  readonly runtime: RemotePiRuntime;
  readonly say: (text: string, cutsIn?: true) => boolean;
  readonly shown: string[];
  readonly heard: (readonly string[])[];
  readonly held: string[];
}

const saved = new Map<string, unknown>();

export function remotePiBench(
  remote: RemotePi,
  prompt: string,
  {
    historyRecovery,
    carried = [],
    ...limits
  }: {
    readonly carried?: readonly RuntimeSteerNote[];
    readonly historyRecovery?: RuntimeHistoryRecovery;
    readonly stopGraceMs?: number;
    readonly pace?: RemotePiPace;
    readonly onToolResult?: (request: RuntimeRequest, result: RemotePiToolResult) => Promise<void>;
  } = {},
): RemotePiBench {
  let listener: ((note: RuntimeSteerNote) => boolean) | undefined;
  let notes = 0;
  const shown: string[] = [];
  const heard: (readonly string[])[] = [];
  const held: string[] = [];
  const runtime = new RemotePiRuntime({
    remote: async () => remote,
    projection: {
      resolveProjection: async () => ({
        systemInstruction: "",
        history: [],
        contextBlocks: [],
        prompt: { id: "p", content: prompt, occurredAt: new Date().toISOString() },
        ...(historyRecovery ? { historyRecovery } : {}),
      }),
      captureFinalAnswer: async ({ text }) => `answer:${text}` as never,
      captureStoppedAnswer: async ({ text }) => `partial:${text}` as never,
    },
    continuations: {
      save: async (_request, value) => {
        const ref = `continuation-${saved.size}`;
        saved.set(ref, JSON.parse(JSON.stringify(value)));
        return ref;
      },
      load: async (_request, ref) => saved.get(ref),
    },
    subscribeSteer: (_run, next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    carriedNotes: async () => carried,
    wordsHeard: (_run, refs) => heard.push(refs),
    wordsHeld: (_run, ref) => held.push(ref),
    onAssistantText: (_request, { text }) => shown.push(text),
    now: () => new Date().toISOString(),
    stopGraceMs: 5000,
    ...limits,
  });
  return {
    runtime,
    shown,
    heard,
    held,
    say: (text, cutsIn) =>
      listener?.({
        ref: `note-${notes++}`,
        modelContent: text,
        ...(cutsIn ? { cutsIn } : {}),
      }) ?? false,
  };
}

export const runtimeRequest = (runId: string, continuationRef?: string) =>
  ({
    runId,
    modelRef: "magpie:test-model",
    dataClassification: "private",
    ...(continuationRef ? { continuationRef } : {}),
  }) as unknown as RuntimeRequest;

export async function collectRun(
  runtime: RemotePiRuntime,
  input: RuntimeRequest,
  seen: (event: RuntimeEvent) => void = () => undefined,
): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of runtime.run(input)) {
    events.push(event);
    seen(event);
  }
  return events;
}
