import path from "node:path";
import { DurableMemoryService, fixedTimeZone } from "@himawari-agent/application";
import { HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionChatDays } from "../../apps/agent-service/src/production-chat-days.ts";
import { ProductionChatDeletion } from "../../apps/agent-service/src/production-chat-deletion.ts";
import { ProductionChatDeletionControl } from "../../apps/agent-service/src/production-chat-deletion-control.ts";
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

afterEach(removeDeviceHarnessDirectories);

let sequence = 0;

function gatewayBody(input: {
  readonly gateway: "v1" | "v2" | "thread-v3";
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly command?: boolean;
  readonly extra?: Record<string, unknown>;
}) {
  sequence += 1;
  return {
    gateway: input.gateway,
    type: input.type,
    messageId: `device-message-${sequence}`,
    ...(input.command === false ? {} : { idempotencyKey: `device-idempotency-${sequence}` }),
    ...(input.gateway === "v2" ? { dataClassification: "private", risk: "low" } : {}),
    payload: input.payload,
    ...input.extra,
  };
}

async function text(h: Harness, client: PairedClient, content: string) {
  sequence += 1;
  const response = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/payloads/text/new",
      body: JSON.stringify({
        idempotencyKey: `device-text-key-${sequence}-padding`,
        content,
        dataClassification: "private",
      }),
    }),
  );
  expect(response.statusCode, response.body).toBe(201);
  return (response.json() as { payloadRef: string }).payloadRef;
}

async function challenge(h: Harness, client: PairedClient) {
  const response = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/approvals/challenge",
      body: "{}",
    }),
  );
  expect(response.statusCode).toBe(201);
  return response.json() as { challenge: string; expiresAt: string };
}

async function gateway(
  h: Harness,
  client: PairedClient,
  body: unknown,
  confirm?: { readonly nonce: string } | "random",
) {
  return send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/gateway",
      body: JSON.stringify(body),
      ...(confirm
        ? {
            confirmKey: client.confirmKeys.privateKey,
            ...(confirm === "random" ? {} : { nonce: confirm.nonce }),
          }
        : {}),
    }),
  );
}

async function threadDetail(h: Harness, client: PairedClient, threadId: string) {
  const response = await gateway(
    h,
    client,
    gatewayBody({
      gateway: "thread-v3",
      type: "thread.detail",
      command: false,
      payload: { threadId, afterSequence: 0, limit: 20 },
    }),
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    payload: {
      thread: { answerLocale: string; revision: number; removalRevision: number };
      messages: { messageId: string }[];
    };
  };
}

async function answerIn(
  h: Harness,
  client: PairedClient,
  threadId: string,
  expectedRevision: number,
  answerLocale: string,
) {
  const resultRef = await text(h, client, "thread-action:locale");
  return gatewayBody({
    gateway: "thread-v3",
    type: "thread.set_answer_locale",
    payload: { threadId, expectedRevision, answerLocale, resultRef },
  });
}

describe("[ADR-0375] 手机删聊天经设备通道", () => {
  const TALK = "thread-device-deletion";
  const DELETION = "chat-deletion:AAAAAAAAAAAAAAAAAAAAAA";
  const withDeletion = () =>
    harness({
      chatDeletionControl: ({ repository, protector, clock }) => {
        const configuration = { ownerId, agentId };
        const now = () => clock.now();
        const payloads = repository.payloadStore(ownerId, agentId);
        const store = repository.chatDeletions();
        return new ProductionChatDeletionControl({
          configuration,
          clock,
          days: new ProductionChatDays({
            configuration,
            store,
            timeZone: fixedTimeZone("Asia/Tokyo"),
            clock,
          }),
          deletion: new ProductionChatDeletion({
            configuration,
            store,
            payloads,
            protector,
            clock,
            state: repository.productMemoryState(),
            book: repository.memoryBook(),
            authority: () => authority,
            uploads: { stored: async () => [], forget: async () => undefined },
            memory: new DurableMemoryService({
              state: repository.productMemoryState(),
              jobs: repository.memoryProjectionJobs(),
              provider: new HybridMemoryProvider({
                index: repository.memoryIndex(),
                embedder: null,
                embeddableClassifications: [],
                now,
              }),
              content: { readText: async () => "" },
              workerId: "device-chat-deletion",
              now,
            }),
          }),
        });
      },
    });

  async function say(h: Harness, messageId: string, text: string) {
    const contentRef = await protectPayload(h, `say:${messageId}`, text);
    const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
    try {
      database
        .prepare(
          `INSERT INTO thread_messages (id, owner_id, agent_id, thread_id, revision, sequence,
            role, content_ref, classification, committed_at)
          VALUES (?, ?, ?, ?, 1, 1, 'owner', ?, 'private', ?)`,
        )
        .run(messageId, ownerId, agentId, TALK, contentRef, h.clock.now());
    } finally {
      database.close();
    }
  }

  async function read(h: Harness, client: PairedClient, type: string) {
    const response = await gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type, command: false, payload: {} }),
    );
    expect(response.statusCode, response.body).toBe(200);
    return JSON.parse(response.body).payload;
  }

  const remove = () =>
    gatewayBody({
      gateway: "v2",
      type: "chat.deletion.delete",
      payload: {
        deletionId: DELETION,
        rounds: { threadId: TALK, messageIds: ["message-1"], days: null },
        forgetMemories: true,
        deleteFiles: true,
      },
    });

  it("没刷脸删不掉；刷了脸，那一天从日子里消失、进回收站，放回又回来", async () => {
    const h = await withDeletion();
    const client = await pairAndConfirm(h);
    await createThread(h, TALK);
    await say(h, "message-1", "周五去大阪");
    expect((await read(h, client, "chat.deletion.days.read")).days).toMatchObject([{ rounds: 1 }]);

    const shown = async () => {
      const { thread, messages } = (await threadDetail(h, client, TALK)).payload;
      return { removal: thread.removalRevision, said: messages.map((each) => each.messageId) };
    };
    expect(await shown()).toEqual({ removal: 0, said: ["message-1"] });

    expect((await gateway(h, client, remove())).statusCode).toBe(403);
    expect((await read(h, client, "chat.deletion.trash.read")).deletions).toEqual([]);
    expect((await shown()).removal).toBe(0);

    const { challenge: nonce } = await challenge(h, client);
    const removed = await gateway(h, client, remove(), { nonce });
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await read(h, client, "chat.deletion.days.read")).days).toEqual([]);
    expect((await read(h, client, "chat.deletion.trash.read")).deletions).toMatchObject([
      { deletionId: DELETION, threadId: TALK, rounds: 1 },
    ]);
    const afterRemoval = await shown();
    expect(afterRemoval).toEqual({ removal: expect.any(Number), said: [] });
    expect(afterRemoval.removal).toBeGreaterThan(0);

    const restored = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "chat.deletion.restore",
        payload: { deletionId: DELETION },
      }),
    );
    expect(restored.statusCode, restored.body).toBe(200);
    expect((await read(h, client, "chat.deletion.trash.read")).deletions).toEqual([]);
    expect((await read(h, client, "chat.deletion.days.read")).days).toMatchObject([{ rounds: 1 }]);
    const afterPutBack = await shown();
    expect(afterPutBack.said).toEqual(["message-1"]);
    expect(afterPutBack.removal).toBeGreaterThan(afterRemoval.removal);
    const before = (await threadDetail(h, client, TALK)).payload.thread;
    const changed = await gateway(
      h,
      client,
      await answerIn(h, client, TALK, before.revision, "ja"),
    );
    expect(changed.statusCode, changed.body).toBe(200);
    const moved = (await threadDetail(h, client, TALK)).payload.thread;
    expect(moved.revision).toBeGreaterThan(before.revision);
    expect(moved.removalRevision).toBe(before.removalRevision);
  });

  it("没有装配删聊天时这个操作不可用，不返回空的回收站", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const response = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "chat.deletion.trash.read",
        command: false,
        payload: {},
      }),
    );
    expect(response.statusCode).not.toBe(200);
  });
});
