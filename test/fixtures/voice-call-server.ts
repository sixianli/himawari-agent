import type { AddressInfo } from "node:net";
import path from "node:path";
import type {
  ExecutionLiveFeed,
  ProductConfiguration,
  ThreadCommandService,
  VoiceCallReport,
  VoiceEarPort,
  VoicePhoneMessage,
} from "@himawari-agent/application";
import { createRunId, createThreadId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  VOICE_ADDRESSEE_QUESTION,
  VOICE_CLAIMS_QUESTION,
  VOICE_SIGHT_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { expect } from "vitest";
import { WebSocket } from "ws";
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
import { startJudgmentService } from "./judgment-service.ts";
import { QUICK_TALKER, type QuickTalker } from "./quick-talker.ts";
import { type RecordedVoiceCall, RecordedVoiceFrontHost } from "./recorded-voice-front.ts";

export const VOICE_CREDIT_MICROS = 30_000_000;
export const VIEW = {
  eyeModelRef: "example/quick-eye",
  timeoutMs: 5000,
  maxOutputTokens: 200,
  keepSeconds: 5,
  keepPictures: 4,
  glancePictures: 1,
};
const WAIT_MS = 12_000;
const MIC_STEP_MS = 80;
const MIC_BYTES_PER_MS = 32;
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

async function voiceJudge(
  handOver: (said: string, reply: string | null) => boolean,
  claims: (reply: string) => boolean,
  forOthers: (said: string) => boolean,
  sightOf: (said: string) => string = () => "just_talk",
) {
  const service = await startJudgmentService({
    kinds: ["voiceTurn", "voiceSight"],
    answer: ({ system, data }) => {
      if (system.includes(VOICE_SIGHT_QUESTION.text))
        return { choice: sightOf(String(data["said"])), confidence: 97 };
      const reply = typeof data["reply"] === "string" ? data["reply"] : null;
      if (system.includes(VOICE_CLAIMS_QUESTION.text))
        return { choice: claims(reply ?? "") ? "claims" : "honest", confidence: 97 };
      if (system.includes(VOICE_ADDRESSEE_QUESTION.text))
        return {
          choice: forOthers(String(data["said"])) ? "someone_else" : "himawari",
          confidence: 97,
        };
      return {
        choice: handOver(String(data["said"]), reply) ? "hand_over" : "only_chat",
        confidence: 97,
      };
    },
  });
  closers.push(() => service.close());
  return service;
}

async function* noRunNews(
  _authentication: unknown,
  _subscription: unknown,
  signal?: AbortSignal,
): AsyncGenerator<never> {
  while (!signal?.aborted) await new Promise((resolve) => setTimeout(resolve, 20));
}

export async function voiceCallServer(
  options: {
    readonly play?: RecordedVoiceCall;
    readonly before?: (attempt: number, className: string) => Promise<void>;
    readonly classNames?: readonly string[];
    readonly preferFirstSeconds?: number;
    readonly startupSeconds?: number;
    readonly handOver?: (said: string, reply: string | null) => boolean;
    readonly claims?: (reply: string) => boolean;
    readonly forOthers?: (said: string) => boolean;
    readonly frontWaitSeconds?: number;
    readonly port?: number;
    readonly missesRunNews?: boolean;
    readonly talk?: QuickTalker;
    readonly soul?: () => string;
    readonly live?: ExecutionLiveFeed;
    readonly ear?: VoiceEarPort;
    readonly modal?: { readonly publicOrigin: string; readonly credential: string };
    readonly voicePictures?: ProductionVoiceOptions["voicePictures"];
    readonly sightOf?: (said: string) => string;
  } = {},
) {
  let port = options.port ?? 0;
  const origin =
    options.modal?.publicOrigin ??
    (options.port ? `http://127.0.0.1:${options.port}` : "https://himawari.example");
  const address = () => `ws://127.0.0.1:${port}`;
  const judge = await voiceJudge(
    options.handOver ?? (() => true),
    options.claims ?? (() => false),
    options.forOthers ?? (() => false),
    options.sightOf,
  );
  const host = new RecordedVoiceFrontHost({
    play: options.play ?? null,
    address,
    ...(options.before ? { before: options.before } : {}),
  });
  const failures: string[] = [];
  const reports: VoiceCallReport[] = [];
  const conditions: { readonly microphone: string; readonly words: string }[] = [];
  let commands: ThreadCommandService | undefined;
  let wakes = 0;
  let closeCalls: () => Promise<void> = async () => undefined;
  const h = await harness({
    origin,
    ...(options.live ? { live: options.live } : {}),
    voice: (parts) => {
      commands = parts.commands;
      const voice = createProductionVoice({
        configuration: {
          ownerId,
          agentId,
          publicOrigin: origin,
          secretReferences: [{ ref: "voice-front", version: "v1", purpose: "voice-front-host" }],
          runPolicy: { judgments: judge.judgments },
          voiceCall: {
            host: {
              app: "himawari-voice-front",
              classNames: options.classNames ?? ["VoiceFront"],
              preferFirstSeconds: options.preferFirstSeconds ?? 0,
              startupSeconds: options.startupSeconds ?? 1800,
              method: "serve",
              secretRef: "voice-front",
            },
            session: { voice: "serena", promptLanguage: "zh", decode: { force_yield_after: 0.8 } },
            ...(options.talk ? { talkModelRef: QUICK_TALKER } : {}),
            ...(options.voicePictures ? { view: VIEW } : {}),
            monthlyCreditMicros: VOICE_CREDIT_MICROS,
            frontWaitSeconds: options.frontWaitSeconds ?? 30,
            quietSeconds: 180,
          },
        } as unknown as ProductConfiguration,
        judge: judge.judge,
        ...(options.talk ? { voiceTalk: options.talk.talk } : {}),
        ...(options.voicePictures ? { voicePictures: options.voicePictures } : {}),
        resolveSecret: async (ref) => options.modal?.credential ?? `${ref}-key`,
        store: parts.repository.voiceCalls(),
        threads: parts.repository.threadRepository(),
        commands: parts.commands,
        approvals: parts.repository.authorizationStore(),
        gateway: options.missesRunNews ? { watchExecution: noRunNews } : parts.threadGateway,
        authority: () => authority,
        modelSelection: async () => null,
        payloads: parts.repository.payloadStore(ownerId, agentId),
        protector: parts.protector,
        clock: parts.clock,
        wake: () => {
          wakes += 1;
        },
        stillAllowed: parts.stillAllowed,
        ear: options.ear,
        onReport: (_callId, report) => reports.push(report),
        onPhoneCondition: (_callId, condition) => conditions.push(condition),
        onFailure: (stage, _callId, error) => failures.push(`${stage}: ${String(error)}`),
        ...(options.modal ? {} : { host }),
        ...(options.soul ? { soul: async () => options.soul?.() } : {}),
      });
      closeCalls = async () => {
        await voice?.calls.close();
      };
      return voice;
    },
  });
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
  const store = h.repository.voiceCalls();
  const calls = () => store.since({ ownerId, agentId, at: "2026-11-01T00:00:00.000Z" });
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
  const answer = async (words: string) => {
    const runId = await askedRun();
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
  const writes = async (text: string) =>
    options.live?.assistantText({ threadId, runId: await askedRun(), timestamp: 1, text });
  return {
    h,
    client,
    host,
    judge,
    failures,
    reports,
    conditions,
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
    dial: (callId: string, device = client, voice = "") =>
      dial(h, device, port, threadId, `call=${callId}${voice}`),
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
  let soundBytes = 0;
  socket.on("message", (data, binary) => {
    if (binary) soundBytes += (data as Buffer).byteLength;
    else told.push(JSON.parse(data.toString()) as VoicePhoneMessage);
  });
  expect(await statusOf(socket)).toBe(101);
  const tell = (message: unknown) => socket.send(JSON.stringify(message));
  return {
    socket,
    told,
    tell,
    soundBytes: () => soundBytes,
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
    talkLike: (
      call: Pick<RecordedVoiceCall, "said">,
      voice: Buffer = Buffer.alloc(0),
      startsAtMs = 0,
    ) => {
      const startedAt = Date.now();
      let sent = 0;
      const mic = setInterval(() => {
        if (socket.readyState !== socket.OPEN) return clearInterval(mic);
        while (sent < Date.now() - startedAt) {
          const frame = Buffer.alloc(MIC_STEP_MS * MIC_BYTES_PER_MS);
          voice.subarray(sent * MIC_BYTES_PER_MS).copy(frame);
          socket.send(frame);
          sent += MIC_STEP_MS;
        }
      }, MIC_STEP_MS);
      tell({ type: "mic", at: startsAtMs });
      socket.on("message", (data, binary) => {
        if (binary) return;
        const message = JSON.parse(data.toString()) as VoicePhoneMessage;
        if (message.type !== "settle") return;
        for (const said of call.said)
          if (said.to * 1000 <= Date.now() - startedAt)
            tell({
              type: "heard",
              from: startsAtMs + Math.round(said.from * 1000),
              to: startsAtMs + Math.round(said.to * 1000),
              text: said.phone,
              final: true,
            });
        tell({ type: "settled", through: message.throughMs });
      });
    },
  };
}
