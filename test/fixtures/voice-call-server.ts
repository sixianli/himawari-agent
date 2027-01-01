import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  type CallSightTally,
  ExecutionLiveFeed,
  type ProductConfiguration,
  type ThreadCommandService,
  type VoiceCallReport,
  type VoiceCallStorePort,
  type VoiceEarPort,
  type VoicePhoneMessage,
} from "@himawari-agent/application";
import { createRunId, createThreadId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { expect } from "vitest";
import { WebSocket } from "ws";
import { heardInCalls, LiveCalls, ownerWordsIn } from "../../apps/agent-service/src/live-calls.ts";
import {
  createProductionVoice,
  type ProductionVoiceOptions,
} from "../../apps/agent-service/src/production-voice.ts";
import {
  agentId,
  authority,
  createThread,
  type Harness,
  harness,
  ownerId,
  type PairedClient,
  pairAndConfirm,
  protectPayload,
  removeDeviceHarnessDirectories,
  signedRequest,
} from "./device-api-harness.ts";

export const VIEW = {
  keepSeconds: 5,
  keepPictures: 4,
};
const WAIT_MS = 12_000;
const MIC_BYTES_PER_MS = 32;
const MIC_FRAME_MS = 100;
const closers: (() => Promise<void>)[] = [];

export async function closeVoiceCallServers(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
  await removeDeviceHarnessDirectories();
}

export function until<T>(
  what: string,
  read: () => T | undefined | null | false,
  waitMs = WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + waitMs;
  return new Promise((resolve, reject) => {
    const look = () => {
      const found = read();
      if (found) resolve(found);
      else if (Date.now() > deadline) reject(new Error(`never saw ${what}`));
      else setTimeout(look, 20);
    };
    look();
  });
}

async function* noRunNews(
  _authentication: unknown,
  _subscription: unknown,
  signal?: AbortSignal,
): AsyncGenerator<never> {
  while (!signal?.aborted) await new Promise((resolve) => setTimeout(resolve, 20));
}

export interface VoiceCallServerOptions {
  readonly port?: number;
  readonly missesRunNews?: boolean;
  readonly endWritten?: Promise<void>;
  readonly live?: ExecutionLiveFeed;
  readonly ear?: VoiceEarPort;
  readonly ahead?: ProductionVoiceOptions["ahead"];
  readonly judge?: ProductionVoiceOptions["judge"];
  readonly sees?: boolean;
  readonly modelTakesPictures?: boolean;
  readonly wake?: () => void;
  readonly ownerQueued?: () => void;
  readonly readAloud?: ProductionVoiceOptions["readAloud"];
}

function writesTheEndAfter(store: VoiceCallStorePort, wait: Promise<void>): VoiceCallStorePort {
  return {
    asked: (input) => store.asked(input),
    ended: async (input) => {
      await wait;
      await store.ended(input);
    },
    endLeftOver: (input) => store.endLeftOver(input),
  };
}

export async function voiceCallServer(options: VoiceCallServerOptions = {}) {
  let port = options.port ?? 0;
  const origin = options.port ? `http://127.0.0.1:${options.port}` : "https://himawari.example";
  const live = options.live ?? new ExecutionLiveFeed();
  let started: Harness | undefined;
  const scope = { ownerId, agentId };
  const liveCalls = new LiveCalls({
    heardInCalls: async (runId) =>
      started ? heardInCalls(started.repository.threadRepository(), scope, runId) : [],
    ownerWordsIn: async (threadId, runId) =>
      started ? ownerWordsIn(started.repository.threadRepository(), scope, threadId, runId) : [],
  });
  const failures: string[] = [];
  const reports: VoiceCallReport[] = [];
  const sights: CallSightTally[] = [];
  const conditions: { readonly microphone: string; readonly words: string }[] = [];
  let commands: ThreadCommandService | undefined;
  let wakes = 0;
  let closeCalls: () => Promise<void> = async () => undefined;
  const h = await harness({
    origin,
    live,
    ...(options.ownerQueued ? { ownerQueued: options.ownerQueued } : {}),
    voice: (parts) => {
      commands = parts.commands;
      const voice = createProductionVoice({
        configuration: {
          ownerId,
          agentId,
          publicOrigin: origin,
          voiceCall: {
            quietSeconds: 180,
            ...(options.sees ? { view: VIEW } : {}),
          },
        } as unknown as ProductConfiguration,
        calls: liveCalls,
        ahead: options.ahead,
        judge: options.judge,
        store: options.endWritten
          ? writesTheEndAfter(parts.repository.voiceCalls(), options.endWritten)
          : parts.repository.voiceCalls(),
        threads: parts.repository.threadRepository(),
        runs: parts.repository.runLifecycle(ownerId, agentId, authority),
        commands: parts.commands,
        approvals: parts.repository.authorizationStore(),
        gateway: options.missesRunNews ? { watchExecution: noRunNews } : parts.threadGateway,
        live,
        authority: () => authority,
        modelTakesPictures: async () => options.modelTakesPictures ?? true,
        modelSelection: async () => null,
        payloads: parts.repository.payloadStore(ownerId, agentId),
        protector: parts.protector,
        clock: parts.clock,
        wake: () => {
          wakes += 1;
          options.wake?.();
        },
        stillAllowed: parts.stillAllowed,
        ...(options.readAloud ? { readAloud: options.readAloud } : {}),
        ear: options.ear,
        onReport: (_callId, report) => reports.push(report),
        onPhoneCondition: (_callId, condition) => conditions.push(condition),
        onSight: (_callId, tally) => sights.push(tally),
        onFailure: (stage, _callId, error) => failures.push(`${stage}: ${String(error)}`),
      });
      closeCalls = async () => {
        await voice?.calls.close();
      };
      return voice;
    },
  });
  started = h;
  await h.app.listen({ host: "127.0.0.1", port });
  port = (h.app.server.address() as AddressInfo).port;
  const stop = async () => {
    await h.app.close();
    await closeCalls();
  };
  closers.push(stop);
  const threadId = "thread-voice";
  await createThread(h, threadId);
  const client = await pairAndConfirm(h);
  const calls = () => {
    const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    try {
      return database
        .prepare(
          `SELECT id AS callId, ended_at AS endedAt, end_reason AS endReason
           FROM voice_calls ORDER BY asked_at`,
        )
        .all() as { callId: string; endedAt: string | null; endReason: string | null }[];
    } finally {
      database.close();
    }
  };
  const threads = h.repository.threadRepository();
  const messages = async () => {
    const found = await threads.listMessages(ownerId, agentId, createThreadId(threadId), 0, 100);
    return Promise.all(
      found.map(async ({ id, role, runId, contentRef }) => ({
        id,
        role,
        runId,
        text: await h.readText(contentRef),
      })),
    );
  };
  const askedRun = async () => {
    const asked = (await messages()).findLast(({ role, runId }) => role === "owner" && runId);
    return createRunId(asked?.runId as string);
  };
  const fail = async () => {
    const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    try {
      database.prepare("UPDATE runs SET status = 'failed' WHERE id = ?").run(await askedRun());
    } finally {
      database.close();
    }
  };
  const answer = async (words: string, run?: string) => {
    const runId = run === undefined ? await askedRun() : createRunId(run);
    const thread = await threads.read(ownerId, agentId, createThreadId(threadId));
    const contentRef = await protectPayload(h, `answer-${runId}`, words);
    await commands?.commitAssistantMessage({
      ownerId,
      agentId,
      threadId: createThreadId(threadId),
      expectedThreadRevision: thread?.revision ?? 0,
      turnId: String(runId).replace("run:", "turn:") as never,
      runId,
      idempotencyKey: `final:${runId}`,
      contentRef: contentRef as never,
      dataClassification: "private",
      resultRef: contentRef as never,
    });
  };
  const writes = async (text: string, step = 1, run?: string) => {
    const message = { threadId, runId: run ?? (await askedRun()), timestamp: step };
    live.assistantText({ ...message, text });
    live.assistantTextOver(message);
  };
  return {
    h,
    client,
    liveCalls,
    failures,
    reports,
    conditions,
    sights,
    threadId,
    port,
    calls,
    messages,
    answer,
    writes,
    fail,
    speech: (messageIds: readonly string[]) =>
      threads.readCallSpeech({ ownerId, agentId, messageIds: messageIds as never }),
    wakes: () => wakes,
    stop,
    dial: (callId: string, device = client) =>
      dial(h, device, port, threadId, `call=${callId}&voice=phone`),
  };
}

export function connect(
  h: Harness,
  client: PairedClient | null,
  port: number,
  path: string,
  query: string,
): WebSocket {
  const headers = client
    ? signedRequest(h, client, { method: "GET", path, query }).headers
    : { host: new URL(h.origin).host };
  return new WebSocket(`ws://127.0.0.1:${port}${path}?${query}`, { headers });
}

export function statusOf(socket: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.once("open", () => resolve(101));
    socket.on("error", () => undefined);
  });
}

async function dial(
  h: Harness,
  client: PairedClient,
  port: number,
  threadId: string,
  query: string,
) {
  const path = `/api/device/v1/threads/${threadId}/voice`;
  const socket = connect(h, client, port, path, query);
  const told: VoicePhoneMessage[] = [];
  let micMs = 0;
  socket.on("message", (data) => {
    told.push(JSON.parse(data.toString()) as VoicePhoneMessage);
  });
  expect(await statusOf(socket)).toBe(101);
  const tell = (message: unknown) => socket.send(JSON.stringify(message));
  return {
    socket,
    told,
    tell,
    hears: <Type extends VoicePhoneMessage["type"]>(
      type: Type,
      matches: (message: Extract<VoicePhoneMessage, { type: Type }>) => boolean = () => true,
      waitMs?: number,
    ) =>
      until(
        type,
        () =>
          told.find(
            (message): message is Extract<VoicePhoneMessage, { type: Type }> =>
              message.type === type &&
              matches(message as Extract<VoicePhoneMessage, { type: Type }>),
          ),
        waitMs,
      ),
    said: () => told.flatMap((message) => (message.type === "saying" ? [message.text] : [])),
    states: () => told.flatMap((message) => (message.type === "state" ? [message.now] : [])),
    sounds: async (sound: Buffer) => {
      for (let from = 0; from < sound.byteLength; from += MIC_FRAME_MS * MIC_BYTES_PER_MS) {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(sound.subarray(from, from + MIC_FRAME_MS * MIC_BYTES_PER_MS));
        micMs += MIC_FRAME_MS;
        await new Promise((resolve) => setTimeout(resolve, MIC_FRAME_MS));
      }
    },
    says: (text: string) => {
      micMs += 1_000;
      socket.send(Buffer.alloc(1_000 * MIC_BYTES_PER_MS));
      tell({ type: "heard", from: micMs - 1_000, to: micMs, text, final: true });
    },
  };
}
