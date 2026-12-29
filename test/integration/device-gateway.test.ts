import path from "node:path";
import {
  DEFAULT_SEARCH_ASK,
  DurableMemoryService,
  fixedTimeZone,
  type ProductMemoryRecord,
  type ThreadCommandService,
} from "@himawari-agent/application";
import { createSessionId } from "@himawari-agent/domain";
import { HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ActionUndoService, actionUndoHandlers } from "../../apps/agent-service/src/action-undo.ts";
import { ProductionAbilities } from "../../apps/agent-service/src/production-abilities.ts";
import {
  ownerActionHold,
  ProductionActionControl,
} from "../../apps/agent-service/src/production-action-control.ts";
import { ProductionChatDays } from "../../apps/agent-service/src/production-chat-days.ts";
import { ProductionChatDeletion } from "../../apps/agent-service/src/production-chat-deletion.ts";
import { ProductionChatDeletionControl } from "../../apps/agent-service/src/production-chat-deletion-control.ts";
import { InboxRunRegistry } from "../../apps/agent-service/src/production-inbox-delivery.ts";
import { ProductionMemorySearch } from "../../apps/agent-service/src/production-memory-search.ts";
import { ProductionMessageOptions } from "../../apps/agent-service/src/production-message-options.ts";
import { ProductionOwed } from "../../apps/agent-service/src/production-owed.ts";
import { ProductionOwedControl } from "../../apps/agent-service/src/production-owed-control.ts";
import { ProductionSearchControl } from "../../apps/agent-service/src/production-search.ts";
import { ProductionOwnerSettingsGateway } from "../../apps/agent-service/src/production-settings-gateway.ts";
import {
  ProductionSettingsTools,
  SETTINGS_CHANGE_CAPABILITY_REF,
  scopedSettingsChangeRecords,
} from "../../apps/agent-service/src/production-settings-tools.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import {
  agentId,
  authority,
  authorityLease,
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
      thread: { pinOrder: number | null; revision: number; removalRevision: number };
      messages: { messageId: string }[];
    };
  };
}

async function pin(
  h: Harness,
  client: PairedClient,
  threadId: string,
  expectedRevision: number,
  pinOrder: number,
) {
  const resultRef = await text(h, client, "thread-action:pin");
  return gatewayBody({
    gateway: "thread-v3",
    type: "thread.pin",
    payload: { threadId, expectedRevision, pinOrder, resultRef },
  });
}

async function audits(h: Harness) {
  return (await h.repository.auditLedger().listByAgent(agentId as never, null)).filter((record) =>
    record.action.startsWith("device.gateway."),
  );
}

async function auditTrail(h: Harness) {
  return (await audits(h))
    .map(({ action, targetRef, outcome }) => `${action}:${targetRef}:${outcome}`)
    .sort();
}

describe("[第11批] 原生页面经设备接口走和网页同一个处理程序", () => {
  it("“读”只要设备密钥签名，结果和网页同一个处理程序给的一样", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-gateway-01");
    const detail = await threadDetail(h, client, "thread-gateway-01");
    expect(detail.payload.thread.revision).toBeGreaterThan(0);
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });

  it("“改”没有确认签名时被拒，用一次性挑战值加确认签名才执行，并记审计", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const clear = () =>
      gatewayBody({ gateway: "v2", type: "sensitive.interceptions.clear", payload: {} });

    const unconfirmed = await gateway(h, client, clear());
    expect(unconfirmed.statusCode).toBe(403);
    expect(unconfirmed.json()).toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });

    const notIssued = await gateway(h, client, clear(), "random");
    expect(notIssued.statusCode).toBe(401);
    expect(notIssued.json()).toEqual({ error: { code: "DEVICE_CHALLENGE_INVALID" } });
    expect(await audits(h)).toEqual([]);

    const issued = await challenge(h, client);
    const confirmed = await gateway(h, client, clear(), { nonce: issued.challenge });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(await auditTrail(h)).toEqual([
      `device.gateway.change:${client.deviceId}:v2:sensitive.interceptions.clear:accepted`,
      `device.gateway.change:${client.deviceId}:v2:sensitive.interceptions.clear:completed`,
    ]);
    await h.repository.close();
  });

  it("对话里能撤回的日常操作只用设备密钥，不刷面容也不记审计", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-gateway-02");
    const revision = (await threadDetail(h, client, "thread-gateway-02")).payload.thread.revision;
    const pinned = await gateway(h, client, await pin(h, client, "thread-gateway-02", revision, 7));
    expect(pinned.statusCode, pinned.body).toBe(200);
    expect((await threadDetail(h, client, "thread-gateway-02")).payload.thread.pinOrder).toBe(7);
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });

  it("挑战值只能用一次、过期作废、不能拿别的设备的来用", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const other = await pairAndConfirm(h);
    const clear = () =>
      gatewayBody({ gateway: "v2", type: "sensitive.interceptions.clear", payload: {} });

    const issued = await challenge(h, client);
    const first = await gateway(h, client, clear(), { nonce: issued.challenge });
    expect(first.statusCode, first.body).toBe(200);
    const reused = await gateway(h, client, clear(), { nonce: issued.challenge });
    expect(reused.statusCode).toBe(401);
    expect(reused.json()).toEqual({ error: { code: "DEVICE_NONCE_REPLAYED" } });

    const foreign = await challenge(h, other);
    const stolen = await gateway(h, client, clear(), { nonce: foreign.challenge });
    expect(stolen.statusCode).toBe(401);
    expect(stolen.json()).toEqual({ error: { code: "DEVICE_CHALLENGE_INVALID" } });

    const late = await challenge(h, client);
    h.clock.advance((h.configuration.current.signatureToleranceSeconds + 1) * 1000);
    const expired = await gateway(h, client, clear(), { nonce: late.challenge });
    expect(expired.statusCode).toBe(401);
    expect(expired.json()).toEqual({ error: { code: "DEVICE_CHALLENGE_INVALID" } });
    expect((await audits(h)).length).toBe(2);
    await h.repository.close();
  });

  it("别的 agent 送来的记忆整批不要免面容；存下要确认签名且不留审计", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const respond = (keep: boolean) =>
      gatewayBody({
        gateway: "v2",
        type: "memory.external.respond",
        payload: { connectionId: "conn-a", through: 1, total: 1, keep, except: [] },
      });
    const keep = await gateway(h, client, respond(true));
    expect(keep.statusCode).toBe(403);
    expect(keep.json()).toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });
    expect(await auditTrail(h)).toEqual([]);
    const decline = await gateway(h, client, respond(false));
    expect(decline.json()).not.toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });
    expect((await auditTrail(h))[0]).toContain(
      `device.gateway.tighten:${client.deviceId}:v2:memory.external.respond:accepted`,
    );
    await h.repository.close();
  });

  it("关掉一种推送只用设备密钥就过了面容这一关，打开要确认签名", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const kinds = async () => {
      const response = await gateway(
        h,
        client,
        gatewayBody({ gateway: "v2", type: "push.status.read", command: false, payload: {} }),
      );
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { payload: { kinds: string[] } }).payload.kinds;
    };
    const runEnabled = async () => (await kinds()).includes("run");
    const set = (enabled: boolean) =>
      gatewayBody({ gateway: "v2", type: "push.kind.set", payload: { kind: "run", enabled } });
    const off = await gateway(h, client, set(false));
    expect(off.statusCode, off.body).toBe(200);
    expect(await runEnabled()).toBe(false);

    const onWithoutFace = await gateway(h, client, set(true));
    expect(onWithoutFace.statusCode).toBe(403);
    expect(onWithoutFace.json()).toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });
    expect(await runEnabled()).toBe(false);

    const issued = await challenge(h, client);
    const on = await gateway(h, client, set(true), { nonce: issued.challenge });
    expect(on.statusCode, on.body).toBe(200);
    expect(await runEnabled()).toBe(true);
    expect(await auditTrail(h)).toEqual([
      `device.gateway.change:${client.deviceId}:v2:push.kind.set:accepted`,
      `device.gateway.change:${client.deviceId}:v2:push.kind.set:completed`,
      `device.gateway.tighten:${client.deviceId}:v2:push.kind.set:accepted`,
      `device.gateway.tighten:${client.deviceId}:v2:push.kind.set:completed`,
    ]);
    await h.repository.close();
  });

  it("确认签名算近期身份验证：永久删除对话只有确认过的请求能做", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-gateway-04");
    const revision = (await threadDetail(h, client, "thread-gateway-04")).payload.thread.revision;
    const deletion = async () =>
      gatewayBody({
        gateway: "thread-v3",
        type: "thread.delete_permanently",
        payload: {
          threadId: "thread-gateway-04",
          expectedRevision: revision,
          reasonCode: "OWNER_REQUESTED",
          authorizationRef: "device",
          recentAuthenticationRef: "device",
          resultRef: await text(h, client, "thread-action:delete"),
        },
      });
    const unconfirmed = await gateway(h, client, await deletion());
    expect(unconfirmed.statusCode).toBe(403);
    expect(unconfirmed.json()).toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });

    const issued = await challenge(h, client);
    const confirmed = await gateway(h, client, await deletion(), { nonce: issued.challenge });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    await h.repository.close();
  });

  it("正文带别的设置的开关和记忆的每种动作都算“改”，只用设备密钥签被拒", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const requests = [
      ...[
        "correct",
        "archive",
        "delete",
        "restore",
        "confirm",
        "recover",
        "pin",
        "unpin",
        "restore_version",
      ].map((action) =>
        gatewayBody({
          gateway: "v2",
          type: "memory.mutate",
          payload: { action, memoryId: "memory-x" },
        }),
      ),
      gatewayBody({
        gateway: "v2",
        type: "push.kind.set",
        payload: { kind: "run", enabled: false, extra: true },
      }),
      gatewayBody({
        gateway: "v2",
        type: "memory.settings.set",
        payload: { capturePaused: true, extra: true },
      }),
    ];
    for (const body of requests) {
      const response = await gateway(h, client, body);
      expect(response.statusCode, JSON.stringify(body.payload)).toBe(403);
      expect(response.json()).toEqual({ error: { code: "DEVICE_GATEWAY_CONFIRM_REQUIRED" } });
    }
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });

  it("同一个挑战值并发用两次，只有一次成功", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const issued = await challenge(h, client);
    const clear = () =>
      gatewayBody({ gateway: "v2", type: "sensitive.interceptions.clear", payload: {} });
    const results = await Promise.all([
      gateway(h, client, clear(), { nonce: issued.challenge }),
      gateway(h, client, clear(), { nonce: issued.challenge }),
    ]);
    expect(results.map((response) => response.statusCode).sort()).toEqual([200, 401]);
    expect(results.find((response) => response.statusCode === 401)?.json()).toEqual({
      error: { code: "DEVICE_NONCE_REPLAYED" },
    });
    expect((await audits(h)).length).toBe(2);
    await h.repository.close();
  });

  it("v2 的查询经设备网关读到的就是网页那份", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const response = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "sensitive.interceptions.read",
        command: false,
        payload: { before: null },
      }),
    );
    expect(response.statusCode, response.body).toBe(200);
    expect((response.json() as { type: string }).type).toBe("sensitive.interceptions.snapshot");
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });

  it("确认过的“改”执行失败时，审计先记了受理、再记失败", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const issued = await challenge(h, client);
    const stale = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "memory.mutate",
        payload: {
          memoryId: "memory-missing",
          action: "archive",
          expectedRevision: 1,
          contentRef: null,
          historyId: null,
        },
      }),
      { nonce: issued.challenge },
    );
    expect(stale.statusCode).not.toBe(200);
    expect(await auditTrail(h)).toEqual([
      `device.gateway.change:${client.deviceId}:v2:memory.mutate:accepted`,
      `device.gateway.change:${client.deviceId}:v2:memory.mutate:failed`,
    ]);
    await h.repository.close();
  });

  it("上传文字和网页那条一样拒绝空的、太长的、多字段的和分级不对的", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const upload = (body: Record<string, unknown>) =>
      send(
        h,
        signedRequest(h, client, {
          method: "POST",
          path: "/api/device/v1/payloads/text/new",
          body: JSON.stringify(body),
        }),
      );
    const valid = {
      idempotencyKey: "device-text-key-reverse-01",
      content: "x",
      dataClassification: "private",
    };
    for (const body of [
      { ...valid, content: "" },
      { ...valid, content: "x".repeat(64 * 1024 + 1) },
      { ...valid, extra: true },
      { ...valid, dataClassification: "secret" },
      { ...valid, idempotencyKey: "short" },
      { content: "x", dataClassification: "private" },
    ]) {
      const response = await upload(body);
      expect(response.statusCode, JSON.stringify(Object.keys(body))).toBe(400);
    }
    const accepted = await upload({ ...valid, content: "x".repeat(64 * 1024) });
    expect(accepted.statusCode, accepted.body).toBe(201);
    await h.repository.close();
  });

  it("拒绝手机上不做的、不认识的、自带身份字段的和自带近期验证引用的请求", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const notOnPhone = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "thread.message.submit",
        payload: {},
      }),
    );
    expect(notOnPhone.statusCode).toBe(403);
    expect(notOnPhone.json()).toEqual({ error: { code: "DEVICE_GATEWAY_NOT_ON_PHONE" } });
    const legacy = await gateway(
      h,
      client,
      gatewayBody({ gateway: "v1", type: "trace.query", command: false, payload: {} }),
    );
    expect(legacy.statusCode).toBe(403);
    expect(legacy.json()).toEqual({ error: { code: "DEVICE_GATEWAY_NOT_ON_PHONE" } });

    const issued = await challenge(h, client);
    const commit = await gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type: "thread.message.submit", payload: {} }),
      { nonce: issued.challenge },
    );
    expect(commit.statusCode).toBe(403);
    expect(commit.json()).toEqual({ error: { code: "DEVICE_GATEWAY_NOT_ON_PHONE" } });
    expect(await auditTrail(h)).toEqual([]);

    const unknown = await gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type: "memory.everything.delete", payload: {} }),
    );
    expect(unknown.statusCode).toBe(404);

    const response = await gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type: "nothing.defined.read", command: false, payload: {} }),
    );
    expect(response.statusCode).toBe(404);

    for (const extra of [
      { scope: { ownerId: "someone-else", agentId } },
      { actor: { actorType: "owner", actorId: ownerId } },
      { authorizationRef: "authorization-from-device" },
    ]) {
      const spoofed = await gateway(
        h,
        client,
        gatewayBody({
          gateway: "v2",
          type: "push.kind.set",
          payload: { kind: "run", enabled: false },
          extra,
        }),
      );
      expect(spoofed.statusCode, JSON.stringify(extra)).toBe(400);
    }

    for (const references of [
      { authorizationRef: "device", recentAuthenticationRef: "sha256:guessed" },
      { authorizationRef: "authorization-guessed", recentAuthenticationRef: "device" },
      { authorizationRef: null, recentAuthenticationRef: "device" },
      { authorizationRef: "device", recentAuthenticationRef: null },
    ]) {
      const issued = await challenge(h, client);
      const presetReference = await gateway(
        h,
        client,
        gatewayBody({
          gateway: "thread-v3",
          type: "thread.delete_permanently",
          payload: {
            threadId: "thread-x",
            expectedRevision: 1,
            reasonCode: "OWNER_REQUESTED",
            ...references,
            resultRef: "delete-result",
          },
        }),
        { nonce: issued.challenge },
      );
      expect(presetReference.statusCode, JSON.stringify(references)).toBe(400);
    }
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });
});

describe("手机搜索页问答经设备通道", () => {
  const memory = {
    id: "memory-allergy",
    ownerId,
    agentId,
    status: "active",
    dataClassification: "private",
    contentRef: "text-allergy",
    sourceRefs: [],
    sourceThreadId: "thread-allergy",
    providerRecordId: "provider-allergy",
    attributes: {
      category: "preference",
      entities: ["花生"],
      validTo: null,
      supersededBy: null,
      origin: "owner",
    },
    updatedAt: "2026-10-22T00:00:00.000Z",
    recordedAt: "2026-10-21T03:00:00.000Z",
  } as unknown as ProductMemoryRecord;
  const searchControl = () =>
    new ProductionSearchControl({
      timeZone: fixedTimeZone("UTC"),
      ownerId: ownerId as ProductMemoryRecord["ownerId"],
      agentId: agentId as ProductMemoryRecord["agentId"],
      settings: DEFAULT_SEARCH_ASK,
      provider: {
        search: async (input) =>
          input.query.includes("过敏")
            ? [{ productMemoryId: memory.id, providerRecordId: "provider-allergy", score: 1 }]
            : [],
      },
      state: { readMany: async () => [memory], listActive: async () => [memory] },
      readText: async () => "我对花生过敏",
      clock: { now: () => "2026-11-14T03:00:00.000Z" },
    });
  const ask = (h: Harness, client: PairedClient, query: string | null) =>
    gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "search.ask.read",
        command: false,
        payload: { query, locale: "zh-CN" },
      }),
    );
  const payloadOf = (body: string) =>
    (JSON.parse(body) as { payload: Record<string, unknown> }).payload;

  it("问得到：回答、来源对话和时间；问不到：服务器给出没找到的话；不问：给建议", async () => {
    const h = await harness({ searchControl: searchControl() });
    const client = await pairAndConfirm(h);
    const found = await ask(h, client, "我对什么过敏");
    expect(found.statusCode, found.body).toBe(200);
    expect(payloadOf(found.body)).toMatchObject({
      state: "answered",
      answer: "我对花生过敏",
      basis: [
        {
          kind: "conversation",
          label: "10 月 21 日你在对话里说的",
          memoryId: "memory-allergy",
          threadId: "thread-allergy",
        },
      ],
    });
    const missing = await ask(h, client, "我住在哪里");
    expect(payloadOf(missing.body)).toMatchObject({
      state: "not_found",
      answer: null,
      basis: [],
      notFoundText: "没有找到相关的内容。",
    });
    const suggestions = await ask(h, client, null);
    expect(payloadOf(suggestions.body)).toMatchObject({ state: "suggestions", asks: [] });
  });

  it("没有装配搜索时这个操作不可用，不返回空答案", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const response = await ask(h, client, "我对什么过敏");
    expect(response.statusCode).not.toBe(200);
  });
});

describe("手机记忆页检索经设备通道", () => {
  const search = (h: Harness, client: PairedClient) =>
    gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "memory.search.read",
        command: false,
        payload: { query: "我对什么过敏" },
      }),
    );

  it("装配了检索时，手机能调到它；没有任何记忆时结果为空", async () => {
    const h = await harness({
      memorySearch: ({ repository }) =>
        new ProductionMemorySearch({
          ownerId: ownerId as ProductMemoryRecord["ownerId"],
          agentId: agentId as ProductMemoryRecord["agentId"],
          provider: new HybridMemoryProvider({
            index: repository.memoryIndex(),
            embedder: null,
            embeddableClassifications: [],
            now: () => "2026-11-26T01:00:00.000Z",
          }),
          state: repository.productMemoryState(),
          readText: async () => undefined,
          embedOutsideRun: (_context, operation) => operation(),
          requestTimeoutMs: 5_000,
          clock: { now: () => "2026-11-26T01:00:00.000Z" },
        }),
    });
    const client = await pairAndConfirm(h);
    const response = await search(h, client);
    expect(response.statusCode, response.body).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      type: "memory.search.snapshot",
      payload: { query: "我对什么过敏", results: [] },
    });
  });

  it("没有装配检索时这个操作不可用", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const response = await search(h, client);
    expect(response.statusCode).not.toBe(200);
  });
});

describe("[ADR-0322] 手机“做过的事”经设备通道", () => {
  const read = (h: Harness, client: PairedClient, threadId: string | null) =>
    gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "actions.read",
        command: false,
        payload: { threadId, before: null },
      }),
    );
  const withHeldMail = () =>
    harness({
      actionControl: ({ repository, clock }) => {
        const scope = { ownerId, agentId };
        const ledger = repository.actionLedger();
        return new ProductionActionControl({
          scope,
          ledger,
          undo: new ActionUndoService({
            scope,
            ledger,
            handlers: new Map(),
            output: async () => undefined,
            clock,
          }),
          hold: ownerActionHold({
            state: repository,
            configuration: scope,
            authority: () => authorityLease,
            clock,
          }),
          threadTitle: async (threadId) => (threadId === "thread-held-mail" ? "约周四的会" : null),
          clock,
        });
      },
    });

  it("手机读到等着发的信、能在窗口里撤回，撤回后它就不再等", async () => {
    const h = await withHeldMail();
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-held-mail");
    const at = h.clock.now();
    await h.repository.actionLedger().record({
      id: "intent:held-mail",
      ownerId,
      agentId,
      runId: "run-held-mail",
      toolCallId: "call-held-mail",
      step: null,
      threadId: "thread-held-mail",
      tool: "mail_send",
      capabilityRef: "builtin:mail_send",
      detail: { zh: "发邮件", en: "Send mail", ja: "メールを送る" },
      title: "发邮件给 田中",
      preview: null,
      undo: "none",
      createdAt: at,
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: new Date(Date.parse(at) + 10_000).toISOString(),
    });
    const before = await read(h, client, "thread-held-mail");
    expect(before.statusCode, before.body).toBe(200);
    expect(JSON.parse(before.body)).toMatchObject({
      type: "actions.snapshot",
      payload: {
        entries: [
          {
            entryId: "intent:held-mail",
            threadTitle: "约周四的会",
            detail: { zh: "发邮件", en: "Send mail", ja: "メールを送る" },
            state: "waiting",
            undo: "withdrawable",
          },
        ],
      },
    });
    const withdrawn = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "actions.change",
        payload: { entryIds: ["intent:held-mail"], action: "withdraw" },
      }),
    );
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    const after = JSON.parse((await read(h, client, "thread-held-mail")).body);
    expect(after.payload.entries).toMatchObject([{ state: "withdrawn", undo: "none" }]);
    expect(JSON.parse((await read(h, client, "thread-other")).body).payload.entries).toEqual([]);
  });

  it("[I-261222-b3b8] 聊天里改过的设置，手机读清单时按现值判断：没再改过能撤，后来在设置页又改过就写后来改过、不给按钮", async () => {
    const settings: { current?: ProductionOwnerSettingsGateway } = {};
    let tools: ProductionSettingsTools | undefined;
    const h = await harness({
      actionControl: ({ repository, clock }) => {
        const scope = { ownerId, agentId };
        const ledger = repository.actionLedger();
        tools = new ProductionSettingsTools({
          gateway: () => settings.current,
          records: scopedSettingsChangeRecords({
            ...scope,
            state: repository,
            authority: () => authorityLease,
            now: () => clock.now(),
          }),
        });
        return new ProductionActionControl({
          scope,
          ledger,
          undo: new ActionUndoService({
            scope,
            ledger,
            handlers: actionUndoHandlers({ settings: tools }),
            output: async () => undefined,
            clock,
          }),
          hold: ownerActionHold({
            state: repository,
            configuration: scope,
            authority: () => authorityLease,
            clock,
          }),
          threadTitle: async () => null,
          clock,
        });
      },
    });
    settings.current = new ProductionOwnerSettingsGateway({
      ownerId,
      gateway: h.gatewayV2,
      sessions: h.repository.sessionDeviceState(),
      authority: () => ({ agentId, ...authority }),
    });
    const client = await pairAndConfirm(h);
    const call = { runId: "run-theme", toolCallId: "call-theme" };
    const changed = await tools?.run(
      {
        ...call,
        capabilityRef: SETTINGS_CHANGE_CAPABILITY_REF,
        arguments: { setting: "owner.preferences.set", values: { theme: "dark" } },
      } as never,
      {
        sessionId: async () => h.webAuthentication.sessionId,
        authorize: async () => ({ recentlyAuthenticated: false }),
        externalSources: async () => [],
      },
    );
    expect(changed).toMatchObject({ confirmed: true, after: { theme: "dark" } });
    const entryId = "intent:theme";
    const ledger = h.repository.actionLedger();
    await ledger.record({
      id: entryId,
      ownerId,
      agentId,
      ...call,
      step: null,
      threadId: "thread-theme",
      tool: "settings_change",
      capabilityRef: SETTINGS_CHANGE_CAPABILITY_REF,
      detail: { zh: "改设置", en: "Change a setting", ja: "設定を変更" },
      title: null,
      preview: null,
      undo: "program",
      createdAt: h.clock.now(),
      state: "started",
      basis: "approved",
      basisRef: null,
      holdUntil: null,
    });
    await ledger.settle({
      ownerId,
      agentId,
      ...call,
      state: "done",
      errorCode: null,
      at: h.clock.now(),
    });
    const listed = async () =>
      JSON.parse((await read(h, client, "thread-theme")).body).payload.entries as unknown;
    expect(await listed()).toMatchObject([{ entryId, undo: "available" }]);

    const current = (await settings.current.query(
      h.webAuthentication.sessionId as string,
      "owner.preferences.read",
    )) as Record<string, unknown>;
    const { name, locale, accent, modelRef, thinkingLevel, revision } = current;
    const later = await gateway(
      h,
      client,
      gatewayBody({
        gateway: "v2",
        type: "owner.preferences.set",
        payload: {
          name,
          locale,
          accent,
          modelRef,
          thinkingLevel,
          theme: "light",
          expectedRevision: revision,
        },
      }),
    );
    expect(later.statusCode, later.body).toBe(200);
    expect(await listed()).toMatchObject([{ entryId, undo: "changed" }]);
  });

  it("没有装配“做过的事”时这个操作不可用，不返回空清单", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    const response = await read(h, client, null);
    expect(response.statusCode).not.toBe(200);
  });
});

describe("[ADR-0377] 手机“欠着的事”经设备通道", () => {
  const read = (h: Harness, client: PairedClient) =>
    gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type: "owed.read", command: false, payload: {} }),
    );
  const change = (h: Harness, client: PairedClient, itemId: string, action: "drop" | "restore") =>
    gateway(
      h,
      client,
      gatewayBody({ gateway: "v2", type: "owed.change", payload: { itemId, action } }),
    );
  const withOwed = async () => {
    const mainThreadId = "thread-owed-main";
    const wired: { owed?: ProductionOwed; commands?: ThreadCommandService } = {};
    const h = await harness({
      owedControl: ({ repository, clock, protector, commands }) => {
        const shared = {
          ownerId,
          agentId,
          payloads: repository.payloadStore(ownerId, agentId),
          protector,
          clock,
          timeZone: fixedTimeZone("Asia/Tokyo"),
          mainThread: { read: async () => mainThreadId },
        };
        const store = repository.owed();
        const owed = new ProductionOwed({
          ...shared,
          store,
          runs: new InboxRunRegistry(),
          abilities: new ProductionAbilities({
            ownerId,
            agentId,
            store,
            sources: [
              {
                name: "built-in",
                read: async () => [
                  { key: "tool:web_search", label: "工具 web_search", definition: "v1" },
                ],
              },
            ],
            clock,
          }),
        });
        Object.assign(wired, { owed, commands });
        return new ProductionOwedControl({
          ...shared,
          store,
          owed,
          threads: repository.threadRepository(),
          messageOptions: new ProductionMessageOptions({
            ...shared,
            state: repository,
            authority: () => authorityLease,
            registry: productionToolActionRegistry(),
            threads: repository.threadRepository(),
            commands,
            owed: () => owed,
          }),
        });
      },
    });
    const client = await pairAndConfirm(h);
    await createThread(h, mainThreadId);
    const threads = h.repository.threadRepository();
    const thread = await threads.read(ownerId, agentId, mainThreadId as never);
    const contentRef = await protectPayload(
      h,
      "owner-asks-to-call",
      "帮我打电话问店里周五几点关门",
    );
    await wired.commands?.admitOwnerMessage({
      ownerId,
      agentId,
      threadId: mainThreadId as never,
      expectedThreadRevision: thread?.revision ?? 0,
      sessionId: createSessionId("session-owner-asks"),
      idempotencyKey: "owner-asks-to-call",
      contentRef: contentRef as never,
      sourceProofRef: "owner-proof",
      dataClassification: "private",
      resultRef: contentRef as never,
    });
    const [said] = await threads.listMessages(ownerId, agentId, mainThreadId as never, 0, 10);
    const recorded = await wired.owed?.run({
      runId: said?.runId,
      toolCallId: "call-owe",
      capabilityRef: "owner.owed.record",
      capabilityHandleRef: null,
      arguments: {
        what: "问店里周五几点关门",
        missing: "打电话",
        progress: "查到了店里的电话",
        owner_messages: [said?.id],
        closest: ["tool:web_search"],
        why_not: "只能搜网页，打不了电话",
        still_wanted: "用户还等着用",
      },
    } as never);
    const item = (recorded?.value as { recorded: string }).recorded;
    return { h, client, item, said };
  };

  it("手机读到欠着的事和你当时的原话，点“不要了”和“放回去”只用设备密钥，不刷面容", async () => {
    const { h, client, item, said } = await withOwed();
    const before = await read(h, client);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toMatchObject({
      type: "owed.snapshot",
      payload: {
        items: [
          {
            itemId: item,
            status: "owed",
            what: "问店里周五几点关门",
            missing: "打电话",
            progress: "查到了店里的电话",
            requests: [{ messageId: said?.id, text: "帮我打电话问店里周五几点关门" }],
            question: null,
          },
        ],
      },
    });
    const dropped = await change(h, client, item, "drop");
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect((await read(h, client)).json()).toMatchObject({
      payload: { items: [{ itemId: item, status: "dropped" }] },
    });
    const restored = await change(h, client, item, "restore");
    expect(restored.statusCode, restored.body).toBe(200);
    expect((await read(h, client)).json()).toMatchObject({
      payload: { items: [{ itemId: item, status: "owed" }] },
    });
    expect(await audits(h)).toEqual([]);
    await h.repository.close();
  });

  it("REVERSE: 没有装配“欠着的事”时读和改都不可用，不返回空清单", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    expect((await read(h, client)).statusCode).not.toBe(200);
    expect((await change(h, client, "o-0000000000", "drop")).statusCode).not.toBe(200);
    await h.repository.close();
  });
});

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
    const unpinned = (await threadDetail(h, client, TALK)).payload.thread;
    const pinned = await gateway(h, client, await pin(h, client, TALK, unpinned.revision, 0));
    expect(pinned.statusCode, pinned.body).toBe(200);
    const moved = (await threadDetail(h, client, TALK)).payload.thread;
    expect(moved.revision).toBeGreaterThan(unpinned.revision);
    expect(moved.removalRevision).toBe(unpinned.removalRevision);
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
