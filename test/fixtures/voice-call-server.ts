import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type {
  ProductConfiguration,
  ThreadCommandService,
  VoicePhoneMessage,
} from "@himawari-agent/application";
import { createRunId, createThreadId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { expect } from "vitest";
import { WebSocket } from "ws";
import { createProductionVoice } from "../../apps/agent-service/src/production-voice.ts";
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
import { type RecordedVoiceCall, RecordedVoiceFrontHost } from "./recorded-voice-front.ts";

const JUDGE_MODEL = "typesafe-ai/jev";
export const VOICE_CREDIT_MICROS = 30_000_000;
const WAIT_MS = 12_000;
const closers: (() => Promise<void>)[] = [];

export async function closeVoiceCallServers(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
  await removeDeviceHarnessDirectories();
}

export function until<T>(what: string, read: () => T | undefined | null | false): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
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

async function judgeServer(handOver: (said: string) => boolean) {
  const asked: { said: string; reply: string | null }[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const { said, reply } = body.input[0].content[0].data;
      asked.push({ said, reply });
      const sure = handOver(said) ? 0.97 : 0.02;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: body.model,
          answers: [
            {
              type: "choice",
              name: body.questions[0].name,
              choice: sure > 0.5 ? "hand_over" : "only_chat",
              confidence: Math.max(sure, 1 - sure),
              probabilities: { hand_over: sure, only_chat: 1 - sure },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { asked, port: (server.address() as AddressInfo).port };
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
    readonly handOver?: (said: string) => boolean;
    readonly frontWaitSeconds?: number;
    readonly port?: number;
    readonly missesRunNews?: boolean;
  } = {},
) {
  let port = options.port ?? 0;
  const origin = options.port ? `http://127.0.0.1:${options.port}` : "https://himawari.example";
  const address = () => `ws://127.0.0.1:${port}`;
  const judge = await judgeServer(options.handOver ?? (() => true));
  const host = new RecordedVoiceFrontHost({
    play: options.play ?? null,
    address,
    ...(options.before ? { before: options.before } : {}),
  });
  const failures: string[] = [];
  let commands: ThreadCommandService | undefined;
  let wakes = 0;
  let closeCalls: () => Promise<void> = async () => undefined;
  const h = await harness({
    origin,
    voice: (parts) => {
      commands = parts.commands;
      const voice = createProductionVoice({
        configuration: {
          ownerId,
          agentId,
          publicOrigin: origin,
          secretReferences: [
            { ref: "voice-front", version: "v1", purpose: "voice-front-host" },
            { ref: "judge", version: "v1", purpose: "model-auth" },
          ],
          runPolicy: { ownerIntentCheck: { model: JUDGE_MODEL, secretRef: "judge" } },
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
            judge: { timeoutMs: 5000 },
            monthlyCreditMicros: VOICE_CREDIT_MICROS,
            frontWaitSeconds: options.frontWaitSeconds ?? 30,
            quietSeconds: 180,
          },
        } as unknown as ProductConfiguration,
        resolveSecret: async (ref) => `${ref}-key`,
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
        onFailure: (stage, _callId, error) => failures.push(`${stage}: ${String(error)}`),
        host,
        fetch: (input, init) =>
          fetch(String(input).replace(/^https:\/\/[^/]+/u, `http://127.0.0.1:${judge.port}`), init),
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
    await closeCalls();
    await h.app.close();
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
  return {
    h,
    client,
    host,
    judge,
    failures,
    threadId,
    port,
    calls,
    messages,
    answer,
    fail,
    speech: (messageIds: readonly string[]) =>
      threads.readCallSpeech({ ownerId, agentId, messageIds: messageIds as never }),
    wakes: () => wakes,
    stop,
    dial: (callId: string, device = client) => dial(h, device, port, threadId, callId),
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
  callId: string,
) {
  const path = `/api/device/v1/threads/${threadId}/voice`;
  const socket = connect(h, client, port, path, `call=${callId}`);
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
    ) =>
      until(type, () =>
        told.find(
          (message): message is Extract<VoicePhoneMessage, { type: Type }> =>
            message.type === type && matches(message as Extract<VoicePhoneMessage, { type: Type }>),
        ),
      ),
    talkLike: (call: RecordedVoiceCall) => {
      const startedAt = Date.now();
      const mic = setInterval(() => {
        if (socket.readyState === socket.OPEN) socket.send(Buffer.alloc(80 * 32, 0));
        else clearInterval(mic);
      }, 80);
      tell({ type: "mic", at: 0 });
      socket.on("message", (data, binary) => {
        if (binary) return;
        const message = JSON.parse(data.toString()) as VoicePhoneMessage;
        if (message.type !== "settle") return;
        for (const said of call.said)
          if (said.to * 1000 <= Date.now() - startedAt)
            tell({
              type: "heard",
              from: Math.round(said.from * 1000),
              to: Math.round(said.to * 1000),
              text: said.phone,
              final: true,
            });
        tell({ type: "settled", through: message.throughMs });
      });
    },
  };
}
