import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ProductConfiguration,
  ThreadCommandService,
  VoicePhoneMessage,
} from "@himawari-agent/application";
import { createRunId, createThreadId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";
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
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";
import {
  type RecordedVoiceCall,
  RecordedVoiceFrontHost,
  recordedVoiceCall,
} from "../fixtures/recorded-voice-front.ts";

const JUDGE_MODEL = "typesafe-ai/jev";
const CREDIT = 30_000_000;
const WAIT_MS = 12_000;
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  await removeDeviceHarnessDirectories();
});

function until<T>(what: string, read: () => T | undefined | null | false): Promise<T> {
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

async function setup(
  options: {
    readonly play?: RecordedVoiceCall;
    readonly before?: () => Promise<void>;
    readonly handOver?: (said: string) => boolean;
    readonly frontWaitSeconds?: number;
  } = {},
) {
  let port = 0;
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
    voice: (parts) => {
      commands = parts.commands;
      const voice = createProductionVoice({
        configuration: {
          ownerId,
          agentId,
          publicOrigin: "https://himawari.example",
          secretReferences: [
            { ref: "voice-front", version: "v1", purpose: "voice-front-host" },
            { ref: "judge", version: "v1", purpose: "model-auth" },
          ],
          runPolicy: { ownerIntentCheck: { model: JUDGE_MODEL, secretRef: "judge" } },
          voiceCall: {
            host: {
              app: "himawari-voice-front",
              className: "VoiceFront",
              method: "serve",
              secretRef: "voice-front",
            },
            session: { voice: "serena", promptLanguage: "zh", decode: { force_yield_after: 0.8 } },
            judge: { timeoutMs: 5000 },
            monthlyCreditMicros: CREDIT,
            frontWaitSeconds: options.frontWaitSeconds ?? 30,
            quietSeconds: 180,
          },
        } as unknown as ProductConfiguration,
        resolveSecret: async (ref) => `${ref}-key`,
        store: parts.repository.voiceCalls(),
        threads: parts.repository.threadRepository(),
        commands: parts.commands,
        approvals: parts.repository.authorizationStore(),
        gateway: parts.threadGateway,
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
  await h.app.listen({ host: "127.0.0.1", port: 0 });
  port = (h.app.server.address() as AddressInfo).port;
  closers.push(async () => {
    await closeCalls();
    await h.app.close();
  });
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
  const answer = async (words: string) => {
    const asked = (await messages()).findLast(({ role, runId }) => role === "owner" && runId);
    const runId = createRunId(asked?.runId as string);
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
    speech: (messageIds: readonly string[]) =>
      threads.readCallSpeech({ ownerId, agentId, messageIds: messageIds as never }),
    wakes: () => wakes,
    dial: (callId: string, device = client) => dial(h, device, port, threadId, callId),
  };
}

function connect(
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

function statusOf(socket: WebSocket): Promise<number> {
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

describe("a voice call over the real device server", () => {
  it("[ADR-0365] carries a recorded call both ways, hands a missed errand to the main conversation, and reads the answer back", async () => {
    const play = recordedVoiceCall("t02");
    const s = await setup({ play });
    const callId = randomUUID();
    const phone = await s.dial(callId);
    await phone.hears("state", ({ state }) => state === "live");
    phone.talkLike(play);

    const kept = await phone.hears("kept");
    const said = play.said[0]?.phone as string;
    const [message] = (await s.messages()).filter(({ role }) => role === "owner");
    expect(message).toMatchObject({ id: kept.ownerMessageId, text: said });
    expect(message?.runId).not.toBeNull();
    expect(s.judge.asked.at(-1)?.said).toBe(said);
    expect((await s.speech([kept.ownerMessageId as string]))[0]).toMatchObject({ callId });
    expect(s.wakes()).toBe(1);
    expect(phone.soundBytes()).toBeGreaterThan(0);
    expect(s.host.micBytes).toBeGreaterThan(0);

    const words = "提醒设好了，后天早上八点半叫你给王建国打电话。";
    await s.answer(words);
    const read = await phone.hears("speaking", ({ readsMessageId }) => readsMessageId !== null);
    const answered = (await s.messages()).find(({ role, runId }) => role === "agent" && runId);
    expect(answered).toMatchObject({ id: read.readsMessageId, text: words });
    expect(s.host.toFront.find(({ role }) => role === "tool")).toMatchObject({
      text: `result done\n${words}`,
      spoken: words,
    });

    s.h.clock.set("2026-11-12T00:02:00.000Z");
    phone.tell({ type: "end" });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "owner" });
    await until("the front to be closed", () =>
      s.host.toFront.some(({ type }) => type === "session.end"),
    );
    const usage = await send(
      s.h,
      signedRequest(s.h, s.client, { method: "GET", path: "/api/device/v1/voice/usage" }),
    );
    expect(usage.statusCode, usage.body).toBe(200);
    expect(usage.json()).toEqual({
      spokenSeconds: 120,
      leftSeconds: expect.any(Number),
      usedMicros: Math.ceil((240 / 3600) * s.host.hourly),
      creditMicros: CREDIT,
      usedUp: false,
      resetsAt: "2026-12-01T00:00:00.000Z",
    });
    expect(await s.calls()).toEqual([
      expect.objectContaining({ callId, hourlyMicros: s.host.hourly, endReason: "owner" }),
    ]);
    expect(s.failures).toEqual([]);
  }, 40_000);

  it("[ADR-0365] sends the first sentence straight to the main conversation while the graphics card is still starting", async () => {
    let open: () => void = () => undefined;
    const starting = new Promise<void>((resolve) => {
      open = resolve;
    });
    const s = await setup({ before: () => starting });
    const phone = await s.dial(randomUUID());
    expect(await phone.hears("state")).toEqual({ type: "state", state: "connecting" });
    phone.tell({ type: "mic", at: 2000 });
    phone.tell({ type: "heard", from: 100, to: 1900, text: "明天早上有什么安排？", final: true });
    phone.tell({ type: "settled", through: 2000 });
    await phone.hears("kept");
    expect(await s.messages()).toMatchObject([{ role: "owner", text: "明天早上有什么安排？" }]);
    await s.answer("明天上午十点开会。");
    open();
    await phone.hears("state", ({ state }) => state === "live");
    await phone.hears("speaking", ({ readsMessageId }) => readsMessageId !== null);
    expect(s.host.toFront.filter(({ type }) => type === "input.text")).toMatchObject([
      { role: "user", text: "[USER TEXT #1]\n明天早上有什么安排？" },
      { role: "tool", spoken: "明天上午十点开会。" },
    ]);
  }, 30_000);

  it("keeps the call when the phone's connection drops and comes back, and ends it when another call starts", async () => {
    const s = await setup();
    const callId = randomUUID();
    const first = await s.dial(callId);
    await first.hears("state", ({ state }) => state === "live");
    first.socket.terminate();
    const again = await s.dial(callId);
    expect(await again.hears("state")).toEqual({ type: "state", state: "live" });
    expect(s.host.tickets).toHaveLength(1);

    const other = await s.dial(randomUUID());
    expect(await again.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
    await other.hears("state", ({ state }) => state === "live");
    expect(s.host.tickets).toHaveLength(2);

    const late = await s.dial(callId);
    expect(await late.hears("ended")).toEqual({ type: "ended", reason: "elsewhere" });
    expect(s.host.tickets).toHaveLength(2);
  }, 30_000);

  it("starts no graphics card once the month's credit is used up, and stops a running call when Modal says it is", async () => {
    const s = await setup();
    const metered = async (call: string, micros: number) => {
      while ((await s.calls()).find(({ callId }) => callId === call)?.meteredMicros !== micros)
        await new Promise((resolve) => setTimeout(resolve, 20));
    };
    const [firstCall, secondCall] = [randomUUID(), randomUUID()];
    const phone = await s.dial(firstCall);
    await phone.hears("state", ({ state }) => state === "live");
    await metered(firstCall, 0);
    s.host.spent = { meteredMicros: 0, billedMicros: 10_000 };
    s.host.leave();
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "credit" });

    s.host.spent = { meteredMicros: CREDIT, billedMicros: 0 };
    const measured = await s.dial(secondCall);
    expect(await measured.hears("ended")).toEqual({ type: "ended", reason: "credit" });
    expect(s.host.tickets).toHaveLength(2);
    await metered(secondCall, CREDIT);

    const refused = await s.dial(randomUUID());
    expect(await refused.hears("ended")).toEqual({ type: "ended", reason: "credit" });
    expect(s.host.tickets).toHaveLength(2);
  }, 30_000);

  it("says the call failed when the graphics card cannot be started, and keeps what was said in the conversation", async () => {
    const s = await setup({
      before: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        throw new Error("no graphics card today");
      },
    });
    const phone = await s.dial(randomUUID());
    phone.tell({ type: "mic", at: 1000 });
    phone.tell({ type: "heard", from: 100, to: 900, text: "帮我查一下天气。", final: true });
    expect(await phone.hears("ended")).toEqual({ type: "ended", reason: "failed" });
    await until("the words to be kept", () => s.wakes() > 0);
    expect(await s.messages()).toMatchObject([{ role: "owner", text: "帮我查一下天气。" }]);
    expect(s.failures).toContain("front: Error: no graphics card today");
  }, 30_000);

  it("refuses callers without a device signature, a front without its one-time ticket, and a call without a number", async () => {
    const s = await setup();
    const path = `/api/device/v1/threads/${s.threadId}/voice`;
    expect(await statusOf(connect(s.h, null, s.port, path, `call=${randomUUID()}`))).toBe(401);
    expect(await statusOf(connect(s.h, s.client, s.port, path, "call=1"))).toBe(400);
    expect(
      await statusOf(
        connect(
          s.h,
          s.client,
          s.port,
          "/api/device/v1/threads/nobody/voice",
          `call=${randomUUID()}`,
        ),
      ),
    ).toBe(404);
    const phone = await s.dial(randomUUID());
    await phone.hears("state", ({ state }) => state === "live");
    for (const authorization of ["", "Bearer nothing", `Bearer ${s.host.tickets[0]}`])
      expect(
        await statusOf(
          new WebSocket(`ws://127.0.0.1:${s.port}/api/device/v1/voice/front`, {
            headers: { host: new URL(s.h.origin).host, authorization },
          }),
        ),
      ).toBe(401);
    expect(s.host.tickets).toHaveLength(1);
  }, 30_000);
});
