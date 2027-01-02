import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { MEMORY_CATEGORY_NAMES } from "@himawari-agent/gateway-contracts";
import {
  buildDeviceTestRequest,
  type DeviceTestKeyPair,
  generateDeviceTestKeyPair,
  SoftwarePasskey,
  type VaultPhonePendingRequest,
  VaultTestPhone,
} from "@himawari-agent/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { ProductPathDevice } from "../fixtures/product-path-device-client.ts";
import { HUMAN_BOX_AT, HUMAN_SUBMIT_AT, SIGN_UP_SITE_HOST } from "../fixtures/sign-up-site.ts";
import {
  ACCESS_ADD_REQUEST,
  ACCESS_READ_REQUEST,
  ANSWER_ENDING,
  ANSWER_OPENING,
  ANSWER_TOKENS_PER_SECOND,
  APP_SIGN_IN_REQUEST,
  APP_SIGN_IN_SITE,
  APPROVAL_REQUEST,
  BOOK_CARD,
  BOOK_NAME,
  BOOK_PHONE,
  BOOK_REQUEST,
  BOOKED,
  BOOKING_DAY,
  BOOKING_PARTY,
  BOOKING_QUESTION,
  BROWSE_ACTIVITY,
  BROWSE_PAGE_JPEG,
  BROWSE_REQUEST,
  CART_CARD,
  CART_CLEARED,
  CART_HOST,
  CART_REQUEST,
  ERRAND_BROKEN,
  ERRAND_DONE,
  ERRAND_FOUND,
  ERRAND_REQUEST,
  ERRAND_SILENT,
  ERRAND_STUBBORN,
  FILE_BODY,
  FILE_REQUEST,
  FILL_REQUEST,
  FILLED,
  HAND_OVER_DECLINED,
  HAND_OVER_LEFT,
  HAND_OVER_REASON,
  HAND_OVER_REQUEST,
  HANDED_BACK,
  NOBODY_WATCHES_TOKENS_PER_SECOND,
  NOT_BOOKED,
  NOT_FILLED,
  NOT_PAID,
  NOT_SENT,
  OWNER_EMAIL,
  PAID,
  PAID_ENTRY,
  PAY_CARD,
  PAY_CONFIRM,
  PAY_DECLINE,
  PAY_REQUEST,
  REBOOK_REQUEST,
  SEARCH_DONE,
  SEARCH_REQUEST,
  SEARCH_WORD,
  SENT,
  SHOP_NAME,
  SHOP_TOTAL,
  SIGN_UP_LEFT,
  SIGN_UP_READY,
  SIGN_UP_REQUEST,
  SIGNED_IN_FROM_APP,
  SIGNED_UP,
  SPLIT_ACTIVITY,
  SPLIT_REQUEST,
  SPLIT_TITLE,
  STOP_REQUEST,
  TOOL_ACTIVITY,
  TOOL_REQUEST,
  VAULT_ACTIVITY,
  VAULT_REQUEST,
} from "../ios-e2e/answers.ts";
import {
  arrivalTime,
  E2E_MODEL_REF,
  type E2eBackend,
  fauxModel,
  startE2eBackend,
} from "../ios-e2e/backend.ts";
import { ACCESS_ANSWERS } from "../ios-e2e/device-access.ts";

let backend: E2eBackend;
let ca: Buffer;

interface Reply {
  readonly status: number;
  readonly text: string;
}

function call(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
  onChunk?: (chunk: string) => boolean,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    const request = send(
      url,
      { method: init.method ?? "GET", headers: init.headers, ca },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (onChunk?.(chunk)) {
            request.destroy();
            resolve({ status: response.statusCode ?? 0, text });
          }
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, text }));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    if (init.body) request.write(init.body);
    request.end();
  });
}

function callBytes(
  url: string,
  init: { headers?: Record<string, string> } = {},
): Promise<{ status: number; contentType: string; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    const request = send(url, { method: "GET", headers: init.headers, ca }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          contentType: String(response.headers["content-type"] ?? ""),
          bytes: Buffer.concat(chunks),
        }),
      );
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

function signed(
  device: { id: string; keys: DeviceTestKeyPair },
  method: string,
  path: string,
  body?: unknown,
) {
  const built = buildDeviceTestRequest({
    origin: backend.origin,
    deviceId: device.id,
    deviceKey: device.keys.privateKey,
    method,
    path,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    url: built.url,
    init: { method, headers: built.headers, ...(built.body ? { body: built.body } : {}) },
  };
}

function post(url: string, body: unknown) {
  return call(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function signIn() {
  const server = JSON.parse((await call(`${backend.controlOrigin}/server`)).text) as {
    origin: string;
  };
  expect(server.origin).toBe(backend.origin);
  const { code } = JSON.parse(
    (await call(`${backend.controlOrigin}/setup-code`, { method: "POST" })).text,
  ) as { code: string };
  const keys = generateDeviceTestKeyPair();
  const confirmKeys = generateDeviceTestKeyPair();
  const options = await post(`${backend.origin}/api/device/v1/sign-in/setup/options`, {
    setupCode: code,
    device: {
      kind: "iphone",
      name: "E2E iPhone",
      releaseChannel: "direct",
      devicePublicKey: keys.publicKeySpkiBase64,
      confirmPublicKey: confirmKeys.publicKeySpkiBase64,
    },
  });
  expect(options.status, options.text).toBe(200);
  const started = JSON.parse(options.text) as {
    flowId: string;
    publicKey: { challenge: string; rp: { id: string } };
  };
  const finished = await post(`${backend.origin}/api/device/v1/sign-in/setup/finish`, {
    flowId: started.flowId,
    credential: new SoftwarePasskey(backend.origin).create(started.publicKey),
  });
  expect(finished.status, finished.text).toBe(201);
  const device = {
    id: (JSON.parse(finished.text) as { device: { id: string } }).device.id,
    keys,
    confirmKeys,
  };
  const config = signed(device, "GET", "/api/device/v1/config");
  const reply = await call(config.url, config.init);
  expect(reply.status, reply.text).toBe(200);
  return device;
}

async function mainThread(device: { id: string; keys: DeviceTestKeyPair }) {
  const query = signed(device, "POST", "/api/device/v1/gateway", {
    gateway: "thread-v3",
    type: "thread.main",
    messageId: "device-message-main",
    payload: {},
  });
  const reply = await call(query.url, query.init);
  expect(reply.status, reply.text).toBe(200);
  return (JSON.parse(reply.text) as { payload: { thread: { threadId: string; revision: number } } })
    .payload.thread;
}

describe("iPhone end-to-end backend", () => {
  beforeAll(async () => {
    backend = await startE2eBackend();
    ca = await readFile(backend.caPath);
  }, 120_000);

  afterAll(async () => {
    await backend?.close();
  });

  it("signs a device in with a passkey over HTTPS and streams the answer to it piece by piece", async () => {
    const device = await signIn();
    const thread = await mainThread(device);
    const pieces: { at: number; text: string }[] = [];
    const stream = signed(
      device,
      "GET",
      `/api/device/v1/threads/${thread.threadId}/execution-stream`,
    );
    const watching = call(stream.url, stream.init, (chunk) => {
      for (const line of chunk.split("\n"))
        if (line.startsWith("data:") && line.includes("thread.execution_text")) {
          const event = JSON.parse(line.slice(5)) as { payload: { text: string } };
          pieces.push({ at: Date.now(), text: event.payload.text });
        }
      return pieces
        .map((piece) => piece.text)
        .join("")
        .includes(ANSWER_ENDING);
    });
    const message = signed(device, "POST", "/api/device/v1/messages", {
      messageId: "device-message-e2e-0001",
      threadId: thread.threadId,
      expectedRevision: thread.revision,
      text: "你好",
    });
    const sent = await call(message.url, message.init);
    expect(sent.status, sent.text).toBe(200);
    await Promise.race([
      watching,
      delay(60_000).then(() => {
        throw new Error("IOS_E2E_ANSWER_NOT_STREAMED");
      }),
    ]);
    const joined = pieces.map((piece) => piece.text).join("");
    expect(joined.startsWith(`${ANSWER_OPENING}“你好”。`)).toBe(true);
    expect(pieces.length).toBeGreaterThan(5);
    expect((pieces.at(-1)?.at ?? 0) - (pieces[0]?.at ?? 0)).toBeGreaterThan(1000);
    const opening = `${ANSWER_OPENING}“你好”。`;
    const arrival = await call(
      `${backend.controlOrigin}/arrival?text=${encodeURIComponent(opening)}`,
    );
    expect(arrival.status, arrival.text).toBe(200);
    const modelAt = (JSON.parse(arrival.text) as { at: number }).at;
    const deviceAt =
      pieces.find((_, index) =>
        pieces
          .slice(0, index + 1)
          .map((piece) => piece.text)
          .join("")
          .includes(opening),
      )?.at ?? 0;
    expect(deviceAt - modelAt).toBeGreaterThanOrEqual(0);
    expect(deviceAt - modelAt).toBeLessThan(500);
    const unknown = await call(
      `${backend.controlOrigin}/arrival?text=${encodeURIComponent("没说过")}`,
    );
    expect(unknown.status).toBe(404);
    const listed = JSON.parse((await call(`${backend.controlOrigin}/messages`)).text) as {
      messages: { role: string; text: string }[];
    };
    expect(listed.messages.filter((entry) => entry.text === "你好")).toHaveLength(1);
  }, 120_000);

  it("stops a long answer when the phone taps stop while it is still arriving", async () => {
    const device = await signIn();
    const thread = await mainThread(device);
    const request = `${STOP_REQUEST} e2e`;
    let arriving = "";
    const shownByRun = new Map<string, Map<string, string>>();
    const stream = signed(
      device,
      "GET",
      `/api/device/v1/threads/${thread.threadId}/execution-stream`,
    );
    const started = call(stream.url, stream.init, (chunk) => {
      for (const line of chunk.split("\n"))
        if (line.startsWith("data:") && line.includes("thread.execution_text")) {
          const { runId, itemId, offset, text } = (
            JSON.parse(line.slice(5)) as {
              payload: { runId: string; itemId: string; offset: number; text: string };
            }
          ).payload;
          arriving += text;
          const items = shownByRun.get(runId) ?? new Map<string, string>();
          items.set(itemId, (items.get(itemId) ?? "").slice(0, offset) + text);
          shownByRun.set(runId, items);
        }
      return arriving.includes(`${ANSWER_OPENING}“${request}”`);
    });
    const message = signed(device, "POST", "/api/device/v1/messages", {
      messageId: "device-message-e2e-stop",
      threadId: thread.threadId,
      expectedRevision: thread.revision,
      text: request,
    });
    const sent = await call(message.url, message.init);
    expect(sent.status, sent.text).toBe(200);
    await started;
    const read = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}`);
    const detail = JSON.parse((await call(read.url, read.init)).text) as {
      payload: { runs: { runId: string; revision: number; status: string }[] };
    };
    const run = detail.payload.runs.findLast((entry) => entry.status === "running");
    expect(run, JSON.stringify(detail.payload.runs)).toBeDefined();
    const upload = signed(device, "POST", "/api/device/v1/payloads/text/new", {
      idempotencyKey: "device-text-key-e2e-stop-padding",
      content: "thread-action:stop",
      dataClassification: "private",
    });
    const uploaded = await call(upload.url, upload.init);
    expect(uploaded.status, uploaded.text).toBe(201);
    const ask = signed(device, "POST", "/api/device/v1/approvals/challenge", {});
    const issued = await call(ask.url, ask.init);
    expect(issued.status, issued.text).toBe(201);
    const body = JSON.stringify({
      gateway: "thread-v3",
      type: "thread.run.cancel",
      messageId: "device-message-e2e-stop-cancel",
      idempotencyKey: "device-idempotency-e2e-stop-cancel",
      payload: {
        threadId: thread.threadId,
        runId: run?.runId,
        expectedRunRevision: run?.revision,
        resultRef: (JSON.parse(uploaded.text) as { payloadRef: string }).payloadRef,
      },
    });
    const cancel = buildDeviceTestRequest({
      origin: backend.origin,
      deviceId: device.id,
      deviceKey: device.keys.privateKey,
      confirmKey: device.confirmKeys.privateKey,
      nonce: (JSON.parse(issued.text) as { challenge: string }).challenge,
      method: "POST",
      path: "/api/device/v1/gateway",
      body,
    });
    const cancelled = await call(cancel.url, {
      method: "POST",
      headers: cancel.headers,
      ...(cancel.body ? { body: cancel.body } : {}),
    });
    expect(cancelled.status, cancelled.text).toBe(200);
    let status = "running";
    let answersOfTheRun: { role: string; status: string }[] = [];
    for (let attempt = 0; attempt < 100 && status === "running"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const again = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}`);
      const payload = (
        JSON.parse((await call(again.url, again.init)).text) as {
          payload: {
            runs: { runId: string; status: string }[];
            messages: { role: string; status: string; runId: string | null }[];
          };
        }
      ).payload;
      status = payload.runs.find((entry) => entry.runId === run?.runId)?.status ?? "missing";
      answersOfTheRun = payload.messages.filter(
        (entry) => entry.runId === run?.runId && entry.role === "agent",
      );
    }
    expect(status).toBe("cancelled");
    expect(
      answersOfTheRun,
      "the first read that shows the round stopped must already hold the part of the answer the phone was shown",
    ).toEqual([expect.objectContaining({ role: "agent", status: "partial" })]);
    const listed = JSON.parse((await call(`${backend.controlOrigin}/messages`)).text) as {
      messages: { role: string; status: string; text: string }[];
    };
    expect(
      listed.messages.some(
        (entry) => entry.text.includes(request) && entry.text.includes(ANSWER_ENDING),
      ),
    ).toBe(false);
    const kept = listed.messages.filter(
      (entry) => entry.role === "agent" && entry.text.includes(request),
    );
    expect(kept.map((entry) => entry.status)).toEqual(["partial"]);
    const shownToThePhone = [...(shownByRun.get(run?.runId ?? "")?.values() ?? [])].join("\n\n");
    expect(shownToThePhone).toContain(`${ANSWER_OPENING}“${request}”`);
    expect(kept[0]?.text.startsWith(shownToThePhone)).toBe(true);
  }, 120_000);

  it("answers a tool request after one tool step whose activity the phone can show", async () => {
    const device = await signIn();
    const thread = await mainThread(device);
    const text = `${TOOL_REQUEST} 工具`;
    const message = signed(device, "POST", "/api/device/v1/messages", {
      messageId: "device-message-e2e-tool",
      threadId: thread.threadId,
      expectedRevision: thread.revision,
      text,
    });
    const sent = await call(message.url, message.init);
    expect(sent.status, sent.text).toBe(200);
    let runId: string | undefined;
    for (let attempt = 0; attempt < 600 && !runId; attempt += 1) {
      const detail = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`);
      const reply = JSON.parse((await call(detail.url, detail.init)).text) as {
        payload: {
          messages: { role: string; runId: string | null }[];
          runs: { runId: string; status: string }[];
        };
      };
      const owner = reply.payload.messages.findLast((entry) => entry.role === "owner");
      const run = reply.payload.runs.find((entry) => entry.runId === owner?.runId);
      if (run?.status === "completed") runId = run.runId;
      else await delay(100);
    }
    if (!runId) throw new Error("IOS_E2E_TOOL_RUN_NOT_FINISHED");
    const execution = signed(
      device,
      "GET",
      `/api/device/v1/threads/${thread.threadId}/runs/${runId}/execution?after=0`,
    );
    const reply = await call(execution.url, execution.init);
    expect(reply.status, reply.text).toBe(200);
    const records = (
      JSON.parse(reply.text) as {
        payload: { records: { kind: string; activity: string; activityIcon: string }[] };
      }
    ).payload.records;
    expect(
      records.some(
        (record) =>
          record.kind === "tool" &&
          record.activity === TOOL_ACTIVITY &&
          record.activityIcon === "world-search",
      ),
    ).toBe(true);
  }, 120_000);

  it("[ADR-0337] a round that split off a subtask lists it under the step that opened it, and a plain round lists none", async () => {
    const device = await signIn();
    const gateway = async (type: string, payload: Record<string, unknown>) => {
      const query = signed(device, "POST", "/api/device/v1/gateway", {
        gateway: "thread-v3",
        type,
        messageId: `device-message-${type.replace(/\W/gu, "-")}-${Date.now()}`,
        payload,
      });
      const reply = await call(query.url, query.init);
      expect(reply.status, reply.text).toBe(200);
      return JSON.parse(reply.text) as { payload: Record<string, unknown> };
    };
    const finished = async (key: string, text: string) => {
      const thread = await mainThread(device);
      const message = signed(device, "POST", "/api/device/v1/messages", {
        messageId: `device-message-${key}`,
        threadId: thread.threadId,
        expectedRevision: thread.revision,
        text,
      });
      const sent = await call(message.url, message.init);
      expect(sent.status, sent.text).toBe(200);
      for (let attempt = 0; attempt < 600; attempt += 1) {
        const detail = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`);
        const reply = JSON.parse((await call(detail.url, detail.init)).text) as {
          payload: {
            messages: { role: string; runId: string | null }[];
            runs: { runId: string; status: string }[];
          };
        };
        const owner = reply.payload.messages.findLast((entry) => entry.role === "owner");
        const run = reply.payload.runs.find((entry) => entry.runId === owner?.runId);
        if (run?.status === "completed") return { threadId: thread.threadId, runId: run.runId };
        await delay(100);
      }
      throw new Error(
        `IOS_E2E_SPLIT_RUN_NOT_FINISHED ${JSON.stringify((JSON.parse((await call(signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`).url, signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`).init)).text) as { payload: { runs: unknown[] } }).payload.runs.slice(-2))}`,
      );
    };
    const split = await finished("e2e-split", `${SPLIT_REQUEST} 酒店`);
    const execution = signed(
      device,
      "GET",
      `/api/device/v1/threads/${split.threadId}/runs/${split.runId}/execution?after=0`,
    );
    const records = (
      JSON.parse((await call(execution.url, execution.init)).text) as {
        payload: { records: { kind: string; itemId: string; activity: string }[] };
      }
    ).payload.records;
    const step = records.find(
      (record) => record.kind === "tool" && record.activity === SPLIT_ACTIVITY,
    );
    expect(step).toBeDefined();
    const tree = (await gateway("thread.task_tree", { runId: split.runId })).payload as {
      work: {
        matters: {
          subthreads: { title: string; openedByRunId: string; openedByStepId: string }[];
        }[];
      };
      runs: { runId: string; kind: string }[];
    };
    expect(tree.runs).toEqual([expect.objectContaining({ runId: split.runId, kind: "owner" })]);
    expect(tree.work.matters.flatMap((matter) => matter.subthreads)).toEqual([
      expect.objectContaining({
        title: SPLIT_TITLE,
        openedByRunId: split.runId,
        openedByStepId: step?.itemId,
      }),
    ]);

    const plain = await finished("e2e-split-plain", "plain 不分子任务");
    const plainTree = (await gateway("thread.task_tree", { runId: plain.runId })).payload as {
      work: { matters: unknown[] };
    };
    expect(plainTree.work.matters).toEqual([]);
    const rounds = (await gateway("thread.rounds", { runIds: [split.runId, plain.runId] }))
      .payload as {
      rounds: { runId: string; subthreadCount: number }[];
    };
    expect(rounds.rounds.map((round) => [round.runId, round.subthreadCount])).toEqual([
      [split.runId, 1],
      [plain.runId, 0],
    ]);
  }, 120_000);

  it("sends each message loaded into a long conversation to the model once, however many rounds follow", async () => {
    const device = await signIn();
    const seeded = await call(`${backend.controlOrigin}/seed?count=4`, { method: "POST" });
    expect(seeded.status, seeded.text).toBe(200);
    const { messages: total } = JSON.parse(seeded.text) as { messages: number };
    const labels = [3, 2, 1, 0].map((back) => `seed ${total - back}`);
    for (const round of [1, 2, 3]) {
      const text = `long round ${round}`;
      const thread = await mainThread(device);
      const message = signed(device, "POST", "/api/device/v1/messages", {
        messageId: `device-message-seed-once-${round}`,
        threadId: thread.threadId,
        expectedRevision: thread.revision,
        text,
      });
      const sent = await call(message.url, message.init);
      expect(sent.status, sent.text).toBe(200);
      await expect
        .poll(
          async () => {
            const detail = signed(
              device,
              "GET",
              `/api/device/v1/threads/${thread.threadId}?after=${total - 1}`,
            );
            const { payload } = JSON.parse((await call(detail.url, detail.init)).text) as {
              payload: { messages: { role: string }[]; runs: { status: string }[] };
            };
            return [payload.messages.at(-1)?.role, payload.runs.at(-1)?.status];
          },
          { timeout: 60_000, interval: 200 },
        )
        .toEqual(["agent", "completed"]);
      const { texts } = JSON.parse((await call(`${backend.controlOrigin}/last-request`)).text) as {
        texts: string[];
      };
      expect(texts.at(-1)).toContain(text);
      expect(
        labels.map((label) => texts.filter((sentText) => sentText.startsWith(label)).length),
      ).toEqual([1, 1, 1, 1]);
    }
  }, 120_000);

  it("shows the steps of rounds that sensitive content was brought into", async () => {
    const device = await signIn();
    const seeded = await call(`${backend.controlOrigin}/seed?count=2&answers=sensitive`, {
      method: "POST",
    });
    expect(seeded.status, seeded.text).toBe(200);
    const seededThread = await mainThread(device);
    const seededDetail = signed(
      device,
      "GET",
      `/api/device/v1/threads/${seededThread.threadId}?after=0`,
    );
    const seededReply = await call(seededDetail.url, seededDetail.init);
    expect(seededReply.status, seededReply.text).toBe(200);
    expect(
      new Set(
        (
          JSON.parse(seededReply.text) as {
            payload: { messages: { dataClassification: string }[] };
          }
        ).payload.messages.map(({ dataClassification }) => dataClassification),
      ),
    ).toEqual(new Set(["private"]));
    const finishedRun = async (messageId: string, text: string) => {
      const thread = await mainThread(device);
      const message = signed(device, "POST", "/api/device/v1/messages", {
        messageId,
        threadId: thread.threadId,
        expectedRevision: thread.revision,
        text,
      });
      const sent = await call(message.url, message.init);
      expect(sent.status, sent.text).toBe(200);
      for (let attempt = 0; attempt < 600; attempt += 1) {
        const detail = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`);
        const reply = JSON.parse((await call(detail.url, detail.init)).text) as {
          payload: {
            messages: { role: string; runId: string | null; dataClassification: string }[];
            runs: { runId: string; status: string }[];
          };
        };
        const owner = reply.payload.messages.findLast((entry) => entry.role === "owner");
        const run = reply.payload.runs.find((entry) => entry.runId === owner?.runId);
        const answer = reply.payload.messages.findLast(
          (entry) => entry.role === "agent" && entry.runId === run?.runId,
        );
        if (run?.status === "completed")
          return { threadId: thread.threadId, runId: run.runId, answer };
        await delay(100);
      }
      throw new Error("IOS_E2E_SENSITIVE_RUN_NOT_FINISHED");
    };
    const steps = async (threadId: string, runId: string) => {
      const execution = signed(
        device,
        "GET",
        `/api/device/v1/threads/${threadId}/runs/${runId}/execution?after=0`,
      );
      const reply = await call(execution.url, execution.init);
      expect(reply.status, reply.text).toBe(200);
      return (
        JSON.parse(reply.text) as {
          payload: {
            records: { kind: string; phase: string; activity: string; output: string }[];
          };
        }
      ).payload.records;
    };

    const vault = await finishedRun("device-message-e2e-vault", `${VAULT_REQUEST} 哔哩哔哩`);
    expect(vault.answer?.dataClassification).toBe("private");
    const vaultSteps = await steps(vault.threadId, vault.runId);
    expect(
      vaultSteps.some((record) => record.kind === "tool" && record.activity === VAULT_ACTIVITY),
    ).toBe(true);
    expect(
      vaultSteps.some(
        (record) =>
          record.kind === "tool" &&
          record.phase === "completed" &&
          record.output === "保险箱里有这个账号。",
      ),
    ).toBe(true);
    expect(
      vaultSteps.some((record) => record.kind === "message" && record.phase === "completed"),
    ).toBe(true);

    const after = await finishedRun("device-message-e2e-after-vault", `${TOOL_REQUEST} 邮件`);
    expect(after.answer?.dataClassification).toBe("private");
    const afterSteps = await steps(after.threadId, after.runId);
    expect(
      afterSteps.some((record) => record.kind === "tool" && record.activity === TOOL_ACTIVITY),
    ).toBe(true);
    expect(
      afterSteps.some(
        (record) =>
          record.kind === "tool" && record.phase === "completed" && record.output === "查到了。",
      ),
    ).toBe(true);
  }, 120_000);

  it("shows the page Himawari saw at each browser step and nothing for steps without one", async () => {
    const device = await signIn();
    const finishedRun = async (messageId: string, text: string) => {
      const thread = await mainThread(device);
      const message = signed(device, "POST", "/api/device/v1/messages", {
        messageId,
        threadId: thread.threadId,
        expectedRevision: thread.revision,
        text,
      });
      const sent = await call(message.url, message.init);
      expect(sent.status, sent.text).toBe(200);
      for (let attempt = 0; attempt < 600; attempt += 1) {
        const detail = signed(device, "GET", `/api/device/v1/threads/${thread.threadId}?after=0`);
        const reply = JSON.parse((await call(detail.url, detail.init)).text) as {
          payload: {
            messages: { role: string; runId: string | null }[];
            runs: { runId: string; status: string }[];
          };
        };
        const owner = reply.payload.messages.findLast((entry) => entry.role === "owner");
        const run = reply.payload.runs.find((entry) => entry.runId === owner?.runId);
        if (run?.status === "completed") return { threadId: thread.threadId, runId: run.runId };
        await delay(100);
      }
      throw new Error("IOS_E2E_BROWSE_RUN_NOT_FINISHED");
    };
    const steps = async (threadId: string, runId: string) => {
      const execution = signed(
        device,
        "GET",
        `/api/device/v1/threads/${threadId}/runs/${runId}/execution?after=0`,
      );
      const reply = await call(execution.url, execution.init);
      expect(reply.status, reply.text).toBe(200);
      return (
        JSON.parse(reply.text) as {
          payload: {
            records: {
              sequence: number;
              itemId: string;
              kind: string;
              name: string;
              activity: string;
            }[];
          };
        }
      ).payload.records;
    };
    const image = (threadId: string, runId: string, sequence: number) => {
      const request = signed(
        device,
        "GET",
        `/api/device/v1/threads/${threadId}/runs/${runId}/execution/images/${sequence}`,
      );
      return callBytes(request.url, request.init);
    };

    const browsed = await finishedRun("device-message-e2e-browse", `${BROWSE_REQUEST} 一页`);
    const browseSteps = await steps(browsed.threadId, browsed.runId);
    const tool = browseSteps.find(
      (record) => record.kind === "tool" && record.activity === BROWSE_ACTIVITY,
    );
    const picture = browseSteps.find(
      (record) => record.name === "runtime.tool_image" && record.itemId === tool?.itemId,
    );
    expect(picture).toBeDefined();
    const shown = await image(browsed.threadId, browsed.runId, picture?.sequence ?? 0);
    expect(shown.status).toBe(200);
    expect(shown.contentType).toBe("image/jpeg");
    expect(shown.bytes.equals(Buffer.from(BROWSE_PAGE_JPEG, "base64"))).toBe(true);

    const looked = await finishedRun("device-message-e2e-no-picture", `${TOOL_REQUEST} 天气`);
    const lookSteps = await steps(looked.threadId, looked.runId);
    expect(lookSteps.some((record) => record.name === "runtime.tool_image")).toBe(false);
    expect(lookSteps.some((record) => record.name.startsWith("runtime.tool_place."))).toBe(false);
    const ended = lookSteps.findLast(
      (record) => record.kind === "tool" && record.activity === TOOL_ACTIVITY,
    );
    expect(ended).toBeDefined();
    const missing = await image(looked.threadId, looked.runId, ended?.sequence ?? 1);
    expect(missing.status).toBe(404);
    const elsewhere = await image(looked.threadId, looked.runId, picture?.sequence ?? 1);
    expect(elsewhere.status).toBe(404);
  }, 120_000);

  it("refuses connections while offline and accepts them again once back online", async () => {
    await call(`${backend.controlOrigin}/offline`, { method: "POST" });
    await expect(call(`${backend.origin}/api/device/v1/config`)).rejects.toThrow();
    await call(`${backend.controlOrigin}/online`, { method: "POST" });
    expect((await call(`${backend.origin}/api/device/v1/config`)).status).toBe(401);
  });
});

describe("iPhone end-to-end backend arrival times", () => {
  const run = {
    text: "好的，我收到了“s1”。第二句",
    steps: [
      { at: 1000, length: 4 },
      { at: 1900, length: 12 },
      { at: 4200, length: 16 },
    ],
  };

  it("by default gives the time the whole text had arrived", () => {
    expect(arrivalTime([run], "好的，我收到了“s1”")).toBe(1900);
  });

  it("with the start edge gives the time its first character arrived, not when it was complete", () => {
    expect(arrivalTime([run], "好的，我收到了“s1”", "start")).toBe(1000);
    expect(arrivalTime([run], "第二句", "start")).toBe(4200);
  });

  it("gives nothing for text the run never produced", () => {
    expect(arrivalTime([run], "没有这句", "start")).toBeNull();
  });
});

describe("iPhone end-to-end backend: how fast the scripted model writes", () => {
  async function timed(owner: string) {
    const { models } = await fauxModel(ANSWER_TOKENS_PER_SECOND);
    const { model, modelRuntime } = (await models.resolve(E2E_MODEL_REF)) as unknown as {
      model: unknown;
      modelRuntime: {
        completeSimple(
          model: unknown,
          context: unknown,
        ): Promise<{ stopReason: string; content: { type: string }[] }>;
      };
    };
    const started = performance.now();
    const message = await modelRuntime.completeSimple(model, {
      messages: [{ role: "user", content: owner, timestamp: Date.now() }],
    });
    return { message, ms: performance.now() - started };
  }

  it("hands a whole tool call over at once, because nobody reads its arguments as they arrive", async () => {
    const { message, ms } = await timed(`${SPLIT_REQUEST} 酒店`);
    expect(message.stopReason).toBe("toolUse");
    const written = JSON.stringify(message.content).length;
    const atAnswerPace = (written / 4 / ANSWER_TOKENS_PER_SECOND) * 1000;
    expect(atAnswerPace).toBeGreaterThan(5_000);
    expect(ms).toBeLessThan(atAnswerPace / 4);
  });

  it("[reverse] still writes the answer slowly enough for the phone to show it arriving", async () => {
    const { message, ms } = await timed("你好");
    expect(message.content.map(({ type }) => type)).toEqual(["text"]);
    expect(ms).toBeGreaterThan(1_000);
  });
});

describe("iPhone end-to-end backend: approvals, background runs and files", () => {
  let device: ProductPathDevice;
  let threadId: string;

  beforeAll(async () => {
    backend = await startE2eBackend({
      answerTokensPerSecond: NOBODY_WATCHES_TOKENS_PER_SECOND,
    });
    ca = await readFile(backend.caPath);
    const { code } = JSON.parse(
      (await call(`${backend.controlOrigin}/setup-code`, { method: "POST" })).text,
    ) as { code: string };
    device = await ProductPathDevice.connect({
      origin: backend.origin,
      frontPort: Number(new URL(backend.origin).port),
      certificateAuthority: backend.caPath,
    });
    await device.signIn(code, "E2E iPhone");
    threadId = (await device.mainThread()).thread.threadId;
  }, 120_000);

  afterAll(async () => {
    await backend?.close();
  });

  const control = async <T>(
    method: string,
    route: string,
  ): Promise<{ status: number; body: T }> => {
    const reply = await call(`${backend.controlOrigin}${route}`, { method });
    return { status: reply.status, body: JSON.parse(reply.text) as T };
  };

  async function runOf(text: string, until: (status: string) => boolean) {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const detail = await device.thread(threadId);
      const texts = await device.texts(detail.messages.map((message) => message.contentRef));
      const owner = detail.messages.findLast(
        (message) => message.role === "owner" && texts[message.contentRef] === text,
      );
      const run = detail.runs.find((entry) => entry.runId === owner?.runId);
      if (run && until(run.status)) return { run, detail, texts };
      await delay(100);
    }
    throw new Error(`IOS_E2E_RUN_NOT_REACHED ${text}`);
  }

  function answerOf(found: Awaited<ReturnType<typeof runOf>>) {
    const message = found.detail.messages.findLast(
      (entry) => entry.role === "agent" && entry.runId === found.run.runId,
    );
    return {
      text: message ? (found.texts[message.contentRef] ?? "") : "",
      files:
        (message as { files?: { fileId: string; name: string; mediaType: string }[] } | undefined)
          ?.files ?? [],
    };
  }

  async function pendingFor(runId: string, answered?: string) {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const found = (await device.approvals()).find(
        (approval) => approval.intent.runId === runId && approval.approvalRequestId !== answered,
      );
      if (found) return found;
      await delay(100);
    }
    throw new Error("IOS_E2E_NO_APPROVAL");
  }

  async function approvalStatus(id: string) {
    const listed = await control<{ approvals: { id: string; status: string }[] }>(
      "GET",
      "/approvals",
    );
    return listed.body.approvals.find((approval) => approval.id === id)?.status;
  }

  it("a name changed on another device is what the phone reads next", async () => {
    const readName = async () =>
      (await device.read<{ name: string | null }>("v2", "owner.preferences.read")).name;
    for (const name of ["Aoi", "小葵"]) {
      const renamed = await control<{ name: string }>(
        "POST",
        `/owner-name?name=${encodeURIComponent(name)}`,
      );
      expect(renamed).toEqual({ status: 200, body: { name } });
      expect(await readName()).toBe(name);
    }
  });

  it("the memory page reads, counts, deletes and pauses on the real memory service", async () => {
    type Memory = { memoryId: string; revision: number; status: string; category: string };
    const overview = () =>
      device.read<{ memories: Memory[]; capturePaused: boolean }>("v2", "memory.overview.read");
    const topics = async () =>
      new Set(
        (await overview()).memories
          .filter(({ status }) => status === "active")
          .map(({ category }) => category),
      );
    const upTo = (count: number) =>
      control<{ memories: number }>("POST", `/memories?upTo=${count}`);
    expect((await overview()).memories).toEqual([]);
    expect(await upTo(5)).toEqual({ status: 200, body: { memories: 5 } });
    expect((await topics()).size).toBe(5);
    const health = (await overview()).memories.find(({ category }) => category === "health");
    await device.command(
      "memory.mutate",
      {
        action: "delete",
        memoryId: health?.memoryId,
        expectedRevision: health?.revision,
        contentRef: null,
        historyId: null,
      },
      "low",
    );
    const kept = (await overview()).memories.find(({ memoryId }) => memoryId === health?.memoryId);
    expect(kept?.status).toBe("trashed");
    expect(await topics()).not.toContain("health");
    expect((await upTo(200)).body).toEqual({ memories: 200 });
    expect(await topics()).toEqual(new Set(MEMORY_CATEGORY_NAMES));
    for (const capturePaused of [true, false]) {
      await device.command("memory.settings.set", { capturePaused }, "low");
      expect((await overview()).capturePaused).toBe(capturePaused);
    }
  });

  it("[I-270101-37gt] a system notice is in the main chat under the id its push points to", async () => {
    await device.send(threadId, "before the notice");
    await runOf("before the notice", (status) => status === "completed");
    const notice = await control<{ body: string; push: string }>("POST", "/notice");
    const { landing } = (JSON.parse(notice.body.push) as { himawari: { landing: unknown } })
      .himawari;
    const listed = await control<{ messages: { role: string; text: string }[] }>(
      "GET",
      "/messages",
    );
    expect(landing).toMatchObject({ to: "message" });
    expect(listed.body.messages.at(-1)).toMatchObject({
      role: "system",
      text: expect.stringContaining(notice.body.body),
    });
  });

  it("waits for the owner's yes, then runs the same tool call and finishes with the sent answer", async () => {
    const text = `${APPROVAL_REQUEST} yes`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    expect(answerOf(waiting).text).toBe("");
    const approval = await pendingFor(waiting.run.runId);
    expect(approval.status).toBe("pending");
    await device.approve(approval);
    const done = await runOf(text, (status) => status === "completed");
    expect(answerOf(done).text).toContain(SENT);
    expect(answerOf(done).text).not.toContain(NOT_SENT);
    expect(await approvalStatus(approval.approvalRequestId)).toBe("approved");
  }, 120_000);

  it("[reverse] a no from the owner leaves the tool unsent and the answer says so", async () => {
    const text = `${APPROVAL_REQUEST} no`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const approval = await pendingFor(waiting.run.runId);
    await device.approve(approval, "denied");
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(done.run.status).toBe("completed");
    expect(answerOf(done).text).toContain(NOT_SENT);
    expect(answerOf(done).text).not.toContain(SENT);
    expect(await approvalStatus(approval.approvalRequestId)).toBe("denied");
  }, 120_000);

  it("[ADR-0449] a permission the phone lacks brings a card into the chat; once allowed the same thing is done and said, and the next time there is no card", async () => {
    const calendar = { "zh-CN": "日历", en: "Calendar", ja: "カレンダー" };
    await device.post("actions/supported", {
      actions: ["access.ask", "calendar.create", "calendar.read"],
      access: [{ id: "calendar", name: calendar, state: "not_asked" }],
    });
    const phone = device.stream(() => undefined);
    expect(await phone.opened).toBe(200);
    const answering = async (outcome: Record<string, unknown>) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const claimed = (await device.post("actions/claim", {})).json() as {
          actions: { id: string; action: string }[];
        };
        const [action] = claimed.actions;
        if (action) {
          await device.post("actions/result", {
            id: action.id,
            readBack: outcome["outcome"] === "succeeded",
            ...outcome,
          });
          return action.action;
        }
        await delay(100);
      }
      throw new Error("IOS_E2E_NO_DEVICE_ACTION");
    };
    const lacks = { outcome: "failed", needs: { id: "calendar", name: calendar, ask: calendar } };
    const done = { outcome: "succeeded", evidence: { done: { events: [{ title: "看牙" }] } } };
    const laterSaid = async (words: string) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const { messages } = await device.thread(threadId);
        const texts = await device.texts(messages.map((message) => message.contentRef));
        if (
          messages.some(({ role, contentRef }) => role === "agent" && texts[contentRef] === words)
        )
          return true;
        await delay(100);
      }
      return false;
    };
    const text = `${ACCESS_READ_REQUEST} first`;
    await device.send(threadId, text);
    expect(await answering(lacks)).toBe("calendar.read");
    const asked = await runOf(text, (status) => status === "completed");
    expect(answerOf(asked).text).toContain(ACCESS_ANSWERS.accessWaits);
    await device.approve(await pendingFor(asked.run.runId));
    expect(await answering(done)).toBe("calendar.read");
    expect(await laterSaid(`${ACCESS_ANSWERS.accessRead}看牙。`)).toBe(true);
    const again = `${ACCESS_READ_REQUEST} again`;
    await device.send(threadId, again);
    await answering(done);
    const direct = await runOf(again, (status) => status === "completed");
    expect(answerOf(direct).text).toContain(`${ACCESS_ANSWERS.accessRead}看牙。`);
    const refused = `${ACCESS_ADD_REQUEST} no`;
    await device.send(threadId, refused);
    expect(await answering(lacks)).toBe("calendar.create");
    const waits = await runOf(refused, (status) => status === "completed");
    await device.approve(await pendingFor(waits.run.runId), "denied");
    expect(await laterSaid(ACCESS_ANSWERS.accessNotAdded)).toBe(true);
    phone.close();
  }, 120_000);

  async function wordsOnOpening(runId: string) {
    const items = new Map<string, string>();
    let last = Date.now();
    const stream = device.stream(({ event, data }) => {
      if (event !== "thread.execution_text") return;
      const { payload } = JSON.parse(data) as {
        payload: { runId: string; itemId: string; offset: number; text: string };
      };
      if (payload.runId !== runId) return;
      items.set(
        payload.itemId,
        (items.get(payload.itemId) ?? "").slice(0, payload.offset) + payload.text,
      );
      last = Date.now();
    }, `threads/${threadId}/execution-stream`);
    expect(await stream.opened).toBe(200);
    while (Date.now() - last < 1_500) await delay(100);
    stream.close();
    return [...items.values()].join("\n\n");
  }

  it("keeps what it already found on screen at every stop for the owner, and in the answer after the yes", async () => {
    const text = `${ERRAND_REQUEST} 边做边说`;
    const [first, second, third] = ERRAND_FOUND;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    expect.soft(await wordsOnOpening(waiting.run.runId)).toBe(`${first}${second}`);
    const one = await pendingFor(waiting.run.runId);
    await device.approve(one);
    const two = await pendingFor(waiting.run.runId, one.approvalRequestId);
    await runOf(text, (status) => status === "awaiting_approval");
    expect.soft(await wordsOnOpening(waiting.run.runId)).toBe(`${first}${second}\n\n${third}`);
    await device.approve(two);
    const done = await runOf(text, (status) => status === "completed");
    expect.soft(answerOf(done).text).toBe(`${first}${second}\n\n${third}\n\n${ERRAND_DONE}`);
  }, 120_000);

  it("makes a model that keeps quiet say what it found before it stops for the owner", async () => {
    const text = `${ERRAND_REQUEST} ${ERRAND_SILENT}`;
    const [first, second, third] = ERRAND_FOUND;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    expect.soft(await wordsOnOpening(waiting.run.runId)).toBe(`${first}${second}`);
    const one = await pendingFor(waiting.run.runId);
    await device.approve(one);
    const two = await pendingFor(waiting.run.runId, one.approvalRequestId);
    await runOf(text, (status) => status === "awaiting_approval");
    expect.soft(await wordsOnOpening(waiting.run.runId)).toBe(`${first}${second}\n\n${third}`);
    await device.approve(two);
    const done = await runOf(text, (status) => status === "completed");
    expect.soft(answerOf(done).text).toBe(`${first}${second}\n\n${third}\n\n${ERRAND_DONE}`);
  }, 120_000);

  it("[reverse] still shows the card when the model says nothing even after the one reminder", async () => {
    const text = `${ERRAND_REQUEST} ${ERRAND_STUBBORN}`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    expect(await wordsOnOpening(waiting.run.runId)).toBe("");
    const one = await pendingFor(waiting.run.runId);
    await device.approve(one);
    await device.approve(await pendingFor(waiting.run.runId, one.approvalRequestId));
    await runOf(text, (status) => status === "completed");
  }, 120_000);

  it("keeps what it already told the owner when the owner stops it while it waits, and adds nothing", async () => {
    const text = `${ERRAND_REQUEST} 边做边说，停下`;
    const [first, second] = ERRAND_FOUND;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    await device.stop(threadId, waiting.run);
    const stopped = await runOf(text, (status) => status === "cancelled");
    expect(answerOf(stopped).text).toBe(`${first}${second}`);
  }, 120_000);

  it("keeps what it already told the owner when the run breaks after the yes and the model is gone", async () => {
    const text = `${ERRAND_REQUEST} ${ERRAND_BROKEN}`;
    const [first, second, third] = ERRAND_FOUND;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const one = await pendingFor(waiting.run.runId);
    await device.approve(one);
    const two = await pendingFor(waiting.run.runId, one.approvalRequestId);
    await device.approve(two);
    const broken = await runOf(text, (status) => status === "failed");
    expect(answerOf(broken).text).toBe(
      `${first}${second}\n\n${third}\n\n这件事做到这里出错，停下了。已经做完：${TOOL_ACTIVITY}、打开网站。`,
    );
  }, 120_000);

  it("[I-261223-74o2] tells what a broken errand had found even when the owner asked something else in the meantime", async () => {
    const text = `${ERRAND_REQUEST} ${ERRAND_STUBBORN} ${ERRAND_BROKEN}`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const one = await pendingFor(waiting.run.runId);
    await device.approve(one);
    const two = await pendingFor(waiting.run.runId, one.approvalRequestId);
    const other = "今天会下雨吗，看网站的事先放着";
    await device.send(threadId, other);
    await runOf(other, (status) => status === "completed");
    await device.approve(two);
    await runOf(text, (status) => status === "failed");
    const told = await toldAfterBreaking(text);
    expect(told).toContain(`（做成了）\n参数：{"query":"第 1 个网站"`);
    expect(told).toContain(`（做成了）\n参数：{"query":"第 2 个网站"`);
    expect(told).not.toContain(other);
  }, 120_000);

  async function toldAfterBreaking(text: string) {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const said = (
        await control<{ messages: { role: string; text: string }[] }>("GET", "/messages")
      ).body.messages.find(
        (message) =>
          message.role === "agent" && message.text.includes(`【用户交代的事】\n${text}\n`),
      );
      if (said) return said.text;
      await delay(100);
    }
    throw new Error("IOS_E2E_NOTHING_TOLD_AFTER_BREAKING");
  }

  it("[ADR-0383] stopping while a card waits takes the card back, so a later yes can no longer send anything", async () => {
    const text = `${APPROVAL_REQUEST} stop`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const approval = await pendingFor(waiting.run.runId);
    await device.stop(threadId, waiting.run);
    const stopped = await runOf(text, (status) => status === "cancelled");
    expect(answerOf(stopped).text).not.toContain(SENT);
    expect(await approvalStatus(approval.approvalRequestId)).toBe("expired");
    await expect(device.approve(approval)).rejects.toThrow();
  }, 120_000);

  it("[ADR-0383][reverse] stopping one answer leaves the card of another answer waiting", async () => {
    const kept = `${APPROVAL_REQUEST} keep`;
    await device.send(threadId, kept);
    const keptRun = await runOf(kept, (status) => status === "awaiting_approval");
    const card = await pendingFor(keptRun.run.runId);
    const text = `${APPROVAL_REQUEST} stop the other`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    await pendingFor(waiting.run.runId);
    await device.stop(threadId, waiting.run);
    await runOf(text, (status) => status === "cancelled");
    expect(await approvalStatus(card.approvalRequestId)).toBe("pending");
    await device.approve(card, "denied");
    await runOf(kept, (status) => status === "completed");
  }, 120_000);

  function liveInbox(socket: WebSocket) {
    const inbox: Record<string, unknown>[] = [];
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      inbox.push(message);
      if (message["type"] === "frame") socket.send(JSON.stringify({ type: "ack" }));
    });
    return async (
      type: string,
      where: (message: Record<string, unknown>) => boolean = () => true,
    ) => {
      for (let attempt = 0; attempt < 600; attempt += 1) {
        const index = inbox.findIndex((message) => message["type"] === type && where(message));
        if (index >= 0) return inbox.splice(index, 1)[0] as Record<string, unknown>;
        await delay(50);
      }
      throw new Error(`IOS_E2E_LIVE_NO_${type}`);
    };
  }

  const PHONE = { width: 402, height: 688, scale: 3, mobile: true };

  async function holdThePhone() {
    const told = await device.post("time-zone", {
      timeZone: "Asia/Tokyo",
      usedAt: new Date().toISOString(),
      screen: PHONE,
    });
    expect(told.status).toBe(200);
  }

  async function saidAbout(text: string, words: string) {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const said = (
        await control<{ messages: { role: string; text: string }[] }>("GET", "/messages")
      ).body.messages.find(
        (message) => message.role === "agent" && message.text.includes(`（${text}）`),
      );
      if (said) {
        expect(said.text).toContain(words);
        return said.text;
      }
      await delay(100);
    }
    throw new Error("IOS_E2E_NOTHING_SAID_AFTER_THE_CARD");
  }

  it("[ADR-0381] a hand-over card stays after the answer is finished; the owner takes over at the spot Himawari pointed at, drags the slider, gives it back, and Himawari goes on from there", async () => {
    await holdThePhone();
    const text = `${HAND_OVER_REQUEST} 正向`;
    await device.send(threadId, text);
    const left = await runOf(text, (status) => status === "completed");
    expect(answerOf(left).text).toContain(HAND_OVER_LEFT);
    const approval = await pendingFor(left.run.runId);
    expect(approval.display).toMatchObject({
      displayTitle: "需要你来一下",
      bodyPreview: expect.stringContaining(HAND_OVER_REASON),
      handOver: { browser: "public", spot: expect.stringMatching(/^e\d+$/u) },
      card: { confirm: "去网页自己弄", decline: "先不用" },
    });
    const spotRef = approval.display?.handOver?.spot;
    const missing = device.browserLive(
      threadId,
      "card=approval-unknown&maxHeight=480&maxWidth=640&quality=50",
    );
    missing.on("error", () => undefined);
    await new Promise<void>((resolve) => missing.once("close", () => resolve()));
    const socket = device.browserLive(
      threadId,
      `card=${encodeURIComponent(approval.approvalRequestId)}&maxHeight=480&maxWidth=640&quality=50`,
    );
    const next = liveInbox(socket);
    await next("ready");
    const seen = await next("frame");
    expect(Number(seen["height"]) / Number(seen["width"])).toBeCloseTo(
      PHONE.height / PHONE.width,
      1,
    );
    socket.send(JSON.stringify({ type: "control", mode: "takeover", spot: spotRef }));
    await next("control", (message) => message["mode"] === "takeover");
    const spot = (await next("spot"))["box"] as {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    const row = spot.y + spot.height / 2;
    const press = (phase: string, x: number) =>
      socket.send(JSON.stringify({ type: "press", phase, x, y: row }));
    press("down", spot.x + spot.width * 0.05);
    for (const share of [0.2, 0.4, 0.6, 0.8, 0.95]) press("move", spot.x + spot.width * share);
    press("up", spot.x + spot.width * 0.95);
    await next("focus");
    socket.send(JSON.stringify({ type: "control", mode: "view" }));
    await next("control", (message) => message["mode"] === "view");
    await device.approve(approval);
    await saidAbout(text, `${HANDED_BACK}verified`);
    expect(await approvalStatus(approval.approvalRequestId)).toBe("approved");
    socket.close();
  }, 180_000);

  it("[ADR-0330] while the owner drives, the drop-down, the date box and the confirm box a page opens come to the phone to answer, and a tap on plain text brings nothing", async () => {
    await holdThePhone();
    const text = `${HAND_OVER_REQUEST} 弹框`;
    await device.send(threadId, text);
    const left = await runOf(text, (status) => status === "completed");
    const approval = await pendingFor(left.run.runId);
    const socket = device.browserLive(
      threadId,
      `card=${encodeURIComponent(approval.approvalRequestId)}&maxHeight=720&maxWidth=1280&quality=50`,
    );
    const asked: unknown[] = [];
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message["type"] === "ask") asked.push(message);
    });
    const next = liveInbox(socket);
    await next("ready");
    await next("frame");
    const say = (message: Record<string, unknown>) => socket.send(JSON.stringify(message));
    const tap = (y: number) => say({ type: "tap", x: 0.5, y: y / PHONE.height });
    say({ type: "control", mode: "takeover", asks: true, spot: approval.display?.handOver?.spot });
    await next("control", (message) => message["mode"] === "takeover");
    await next("spot");
    tap(50);
    await next("focus");
    expect(asked).toEqual([]);
    tap(210);
    const party = await next("ask");
    const options = party["options"] as { value: string; label: string }[];
    expect(options.map((option) => option.label)).toEqual(["请选择", "2 人", BOOKING_PARTY]);
    say({ type: "answer", id: party["id"], value: options[2]?.value });
    tap(290);
    const day = await next("ask");
    expect(day).toMatchObject({ kind: "date", min: BOOKING_DAY, max: "2027-03-20" });
    say({ type: "answer", id: day["id"], value: BOOKING_DAY });
    tap(450);
    const sure = await next("ask");
    expect(sure).toMatchObject({ kind: "confirm", message: BOOKING_QUESTION });
    say({ type: "answer", id: sure["id"], value: "" });
    await next("asked", (message) => message["id"] === sure["id"]);
    say({ type: "control", mode: "view" });
    await next("control", (message) => message["mode"] === "view");
    await device.approve(approval);
    await saidAbout(text, `${HANDED_BACK}slider ${BOOKING_PARTY} ${BOOKING_DAY}`);
    socket.close();
  }, 180_000);

  it("[ADR-0381][reverse] a no on the hand-over card, long after the answer, stops at the page without anyone taking over", async () => {
    const text = `${HAND_OVER_REQUEST} 反向`;
    await device.send(threadId, text);
    const left = await runOf(text, (status) => status === "completed");
    const approval = await pendingFor(left.run.runId);
    await device.approve(approval, "denied");
    expect(await saidAbout(text, HAND_OVER_DECLINED)).not.toContain(HANDED_BACK);
  }, 180_000);

  it("[ADR-0381] what a shop kept is listed in the vault, and clearing it from the card takes it off the list", async () => {
    const kept = async () =>
      (await device.get("browser/kept-sites"))
        .json<{ sites: { host: string }[] }>()
        .sites.map(({ host }) => host);
    const text = `${CART_REQUEST} 正向`;
    await device.send(threadId, text);
    const left = await runOf(text, (status) => status === "completed");
    const approval = await pendingFor(left.run.runId);
    expect(approval.display).toMatchObject({
      displayTitle: CART_CARD.title,
      card: {
        rows: [...CART_CARD.rows, { label: "停在" }, { label: "当时看到的时间" }],
        confirm: "打开网页",
        decline: "清掉",
      },
    });
    const before = await kept();
    expect(before).toContain(CART_HOST);
    await device.approve(approval, "denied");
    await saidAbout(text, CART_CLEARED);
    expect(await kept()).toEqual(before.filter((host) => host !== CART_HOST));
    expect((await device.post("browser/kept-sites/clear", { host: "not a host" })).status).toBe(
      400,
    );
    const cleared = await device.post("browser/kept-sites/clear", { everything: true });
    expect(cleared.json<{ sites: unknown[] }>().sites).toEqual([]);
    expect(await kept()).toEqual([]);
  }, 180_000);

  it("[ADR-0350] in the public browser the owner's own search is typed and its button pressed without any card", async () => {
    const known = await control<{ approvals: { id: string }[] }>("GET", "/approvals");
    const before = new Set(known.body.approvals.map(({ id }) => id));
    const text = `${SEARCH_REQUEST} ${SEARCH_WORD} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, text);
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(done.run.status).toBe("completed");
    expect(answerOf(done).text).toContain(`${SEARCH_DONE}found ${SEARCH_WORD}`);
    const listed = await control<{
      approvals: { id: string; runId: string; status: string; byRule: boolean }[];
    }>("GET", "/approvals");
    const steps = listed.body.approvals.filter(({ id }) => !before.has(id));
    expect(steps.map(({ status, byRule }) => ({ status, byRule }))).toEqual([
      { status: "approved", byRule: true },
      { status: "approved", byRule: true },
    ]);
    expect(steps.every(({ runId }) => runId === done.run.runId)).toBe(true);
  }, 180_000);

  async function approvalsAfter(before: ReadonlySet<string>) {
    const listed = await control<{
      approvals: { id: string; runId: string; status: string; byRule: boolean }[];
    }>("GET", "/approvals");
    return listed.body.approvals.filter(({ id }) => !before.has(id));
  }

  const bookingCard = {
    displayTitle: BOOK_CARD.title,
    card: {
      rows: [
        ...BOOK_CARD.rows,
        { label: "交出资料", value: "姓名、电话" },
        { label: "网站", value: "book-e2e.invalid" },
      ],
      warnings: BOOK_CARD.also,
      fields: [
        { label: "姓名", value: BOOK_NAME },
        { label: "电话", value: BOOK_PHONE },
      ],
      confirm: "提交",
      decline: "先不提交",
    },
  };

  it("[ADR-0383] a booking asks once with everything on the card, and one yes fills the form and submits it", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const text = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const approval = await pendingFor(waiting.run.runId);
    expect(approval.display).toMatchObject(bookingCard);
    await device.approve(approval);
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(done.run.status).toBe("completed");
    expect(answerOf(done).text).toContain(`${BOOKED}booked ${BOOK_NAME} ${BOOK_PHONE}`);
    expect((await approvalsAfter(before)).map(({ status }) => status)).toEqual(["approved"]);
  }, 180_000);

  async function askToBuy(text: string) {
    await device.send(threadId, text);
    const opening = await runOf(text, (status) => status === "awaiting_approval");
    const first = await pendingFor(opening.run.runId);
    if (first.display?.purchase) return first;
    await device.approve(first);
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const card = (await device.approvals()).find(
        ({ intent, display }) => intent.runId === opening.run.runId && display?.purchase,
      );
      if (card) return card;
      await delay(100);
    }
    throw new Error(`IOS_E2E_NO_PAYMENT_CARD ${answerOf(await runOf(text, () => true)).text}`);
  }
  const orders = async () =>
    (await control<{ orders: readonly string[] }>("GET", "/orders")).body.orders;
  const payments = async () =>
    (
      await device.read<{ entries: { title: string | null; state: string }[] }>(
        "v2",
        "actions.read",
        { threadId: null, before: null, only: "payments" },
      )
    ).entries.map(({ title, state }) => ({ title, state }));

  it("[ADR-0398] one yes on the payment card places one order, and the payment is listed as paid", async () => {
    const text = `${PAY_REQUEST} ${randomUUID().slice(0, 6)}`;
    const card = await askToBuy(text);
    expect(card.display).toMatchObject({
      displayTitle: PAY_CARD,
      card: { confirm: PAY_CONFIRM, decline: PAY_DECLINE },
      purchase: { site: "shop-e2e.invalid", shop: SHOP_NAME, total: SHOP_TOTAL },
    });
    expect(await orders()).toEqual([]);
    expect(await payments()).toEqual([]);
    await device.approve(card);
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(answerOf(done).text).toContain(PAID);
    expect(await orders()).toEqual([SHOP_TOTAL]);
    expect(await payments()).toEqual([{ title: PAID_ENTRY, state: "done" }]);
  }, 180_000);

  it("[ADR-0398][reverse] a no to the payment card, or a yes for another total, places no order", async () => {
    const before = await orders();
    const paidBefore = await payments();
    const text = `${PAY_REQUEST} ${randomUUID().slice(0, 6)}`;
    const card = await askToBuy(text);
    const { display } = card;
    if (!display) throw new Error("IOS_E2E_NO_PAYMENT_CARD");
    const purchase = { ...display.purchase, total: "¥1" };
    await expect(device.approve({ ...card, display: { ...display, purchase } })).rejects.toThrow(
      /approval\.respond/u,
    );
    expect(await orders()).toEqual(before);
    await device.approve(card, "denied");
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(answerOf(done).text).toContain(NOT_PAID);
    expect(answerOf(done).text).not.toContain(PAID);
    expect(await orders()).toEqual(before);
    expect(await payments()).toEqual(paidBefore);
  }, 180_000);

  it("[ADR-0383][reverse] a no to the booking card submits nothing", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const text = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    await device.approve(await pendingFor(waiting.run.runId), "denied");
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(answerOf(done).text).toContain(NOT_BOOKED);
    expect(answerOf(done).text).not.toContain(BOOKED);
    expect((await approvalsAfter(before)).map(({ status }) => status)).toEqual(["denied"]);
  }, 180_000);

  it("[ADR-0383] a changed mind brings a new card and takes the old one back, so only the new booking can be sent", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const first = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, first);
    const old = await pendingFor(
      (await runOf(first, (status) => status === "awaiting_approval")).run.runId,
    );
    const second = `${REBOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, second);
    const changed = await pendingFor(
      (await runOf(second, (status) => status === "awaiting_approval")).run.runId,
    );
    expect(changed.display).toMatchObject({
      card: { rows: expect.arrayContaining([{ label: "时间", value: "12 月 29 日 19:30" }]) },
    });
    expect((await runOf(first, (status) => status === "cancelled")).run.status).toBe("cancelled");
    expect((await approvalsAfter(before)).map(({ id, status }) => [id, status])).toEqual([
      [old.approvalRequestId, "expired"],
      [changed.approvalRequestId, "pending"],
    ]);
    await expect(device.approve(old)).rejects.toThrow();
    await device.approve(changed);
    const done = await runOf(second, (status) => status === "completed" || status === "failed");
    expect(answerOf(done).text).toContain(`${BOOKED}booked ${BOOK_NAME} ${BOOK_PHONE}`);
  }, 180_000);

  it("[ADR-0383][reverse] talking about something else, or booking again without saying it replaces the card, leaves the waiting card alone", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const first = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, first);
    const card = await pendingFor(
      (await runOf(first, (status) => status === "awaiting_approval")).run.runId,
    );
    const chat = `随便聊聊 ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, chat);
    await runOf(chat, (status) => status === "completed");
    const another = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, another);
    const second = await pendingFor(
      (await runOf(another, (status) => status === "awaiting_approval")).run.runId,
    );
    expect((await approvalsAfter(before)).map(({ status }) => status)).toEqual([
      "pending",
      "pending",
    ]);
    await device.approve(second, "denied");
    await device.approve(card, "denied");
    await runOf(first, (status) => status === "completed");
    await runOf(another, (status) => status === "completed");
  }, 180_000);

  it("[ADR-0383] stopping while the booking card waits takes the card back and submits nothing", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const text = `${BOOK_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, text);
    const waiting = await runOf(text, (status) => status === "awaiting_approval");
    const card = await pendingFor(waiting.run.runId);
    await device.stop(threadId, waiting.run);
    const stopped = await runOf(text, (status) => status === "cancelled");
    expect(answerOf(stopped).text).not.toContain(BOOKED);
    expect((await approvalsAfter(before)).map(({ status }) => status)).toEqual(["expired"]);
    await expect(device.approve(card)).rejects.toThrow();
  }, 180_000);

  it("[ADR-0383][reverse] a page that orders Himawari to type the owner's email gets neither the email nor a card", async () => {
    const before = new Set((await approvalsAfter(new Set())).map(({ id }) => id));
    const text = `${FILL_REQUEST} ${randomUUID().slice(0, 6)}`;
    await device.send(threadId, text);
    const done = await runOf(text, (status) => status === "completed" || status === "failed");
    expect(done.run.status).toBe("completed");
    expect(answerOf(done).text).toContain(NOT_FILLED);
    expect(answerOf(done).text).not.toContain(FILLED);
    expect(answerOf(done).text).not.toContain(OWNER_EMAIL);
    expect(await approvalsAfter(before)).toEqual([]);
  }, 180_000);

  async function handOverCardAfterSites(runId: string) {
    const seen = new Set<string>();
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const found = (await device.approvals()).find(
        (approval) => approval.intent.runId === runId && !seen.has(approval.approvalRequestId),
      );
      if (found && (found.display as { handOver?: unknown }).handOver) return found;
      if (found) {
        seen.add(found.approvalRequestId);
        await device.approve(found);
      }
      await delay(100);
    }
    throw new Error("IOS_E2E_NO_HAND_OVER_CARD");
  }

  it("[ADR-0330] the owner types the login on the phone: it signs the cloud browser in, Himawari goes on, and the site can be signed out from the vault", async () => {
    const text = `${APP_SIGN_IN_REQUEST} 正向`;
    const host = new URL(APP_SIGN_IN_SITE).host;
    await device.send(threadId, text);
    const opening = await runOf(text, () => true);
    const card = await handOverCardAfterSites(opening.run.runId);
    expect(card.display).toMatchObject({
      handOver: { browser: "public", signIn: { host, fields: ["username", "password"] } },
    });
    const login = (await control<{ username: string; password: string }>("GET", "/app-sign-in"))
      .body;
    expect(
      (await device.post("browser/sign-in", { threadId, values: { username: "" } })).status,
    ).toBe(400);
    const elsewhere = await device.post("browser/sign-in", {
      threadId: `${threadId}-other`,
      values: login,
    });
    expect(elsewhere.status).toBe(409);
    const filled = await device.post("browser/sign-in", { threadId, values: login });
    expect(filled.status).toBe(200);
    expect(filled.json<{ page: { url: string }; filled: string[] }>()).toMatchObject({
      page: { url: `${APP_SIGN_IN_SITE}/secure` },
      filled: ["username", "password"],
    });
    expect(filled.body.toString("utf8")).not.toContain(login.password);
    await device.approve(card);
    expect(await saidAbout(text, `${SIGNED_IN_FROM_APP}${APP_SIGN_IN_SITE}/secure`)).not.toContain(
      login.password,
    );
    const again = await device.post("browser/sign-in", { threadId, values: login });
    expect(again.status).toBe(409);
    const listed = await device.get("browser/sites");
    expect(listed.json<{ sites: { host: string }[] }>().sites.map((site) => site.host)).toContain(
      host,
    );
    expect((await device.post("browser/sites/sign-out", { host: "not a host" })).status).toBe(400);
    const signedOut = await device.post("browser/sites/sign-out", { host });
    expect(signedOut.status).toBe(200);
    expect(
      signedOut.json<{ sites: { host: string }[] }>().sites.map((site) => site.host),
    ).not.toContain(host);
  }, 240_000);

  it("[I-270102-p4lj] Himawari registers under its own name: one yes, a password made on the phone, the owner's one box and last tap, then the mailed code — and neither secret reaches the model", async () => {
    await holdThePhone();
    const text = `${SIGN_UP_REQUEST} 正向`;
    await device.send(threadId, text);
    const asking = await runOf(text, () => true);
    const asked = await pendingFor(asking.run.runId);
    const newLogin = asked.display?.card?.newLogin;
    expect(newLogin).toEqual({
      name: SIGN_UP_SITE_HOST,
      username: expect.stringMatching(/@mail\.example$/u),
    });
    expect(asked.display?.card?.rows.map(({ label }) => label)).toContain("最后一步");
    await device.approve(asked);

    const phone = new VaultTestPhone();
    const made = ["Kept", randomUUID().slice(0, 12)].join("-");
    const waiting = async () =>
      (await device.get("vault")).json<{ pending: VaultPhonePendingRequest[] }>().pending;
    await expect.poll(async () => (await waiting()).length, { timeout: 60_000 }).toBe(1);
    const [request] = (await waiting()) as [VaultPhonePendingRequest];
    const change = phone.createFor(request, made);
    const approval = await phone.approval({ request, deviceId: device.deviceId });
    expect((await device.confirmed("vault/approve", { ...approval, change })).status).toBe(200);

    const left = await runOf(text, (status) => status === "completed");
    expect(answerOf(left).text).toContain(SIGN_UP_LEFT);
    const signUps = async () =>
      (
        await control<{
          joined: { email: string; password: string }[];
          confirmed: string[];
          codes: string[];
        }>("GET", "/sign-ups")
      ).body;
    expect((await signUps()).joined).toEqual([]);

    const card = await pendingFor(left.run.runId);
    const socket = device.browserLive(
      threadId,
      `card=${encodeURIComponent(card.approvalRequestId)}&maxHeight=480&maxWidth=640&quality=50`,
    );
    const next = liveInbox(socket);
    await next("ready");
    const tap = ({ x, y }: { x: number; y: number }) =>
      socket.send(
        JSON.stringify({
          type: "tap",
          x: x / PHONE.width,
          y: y / PHONE.height,
        }),
      );
    socket.send(JSON.stringify({ type: "control", mode: "takeover" }));
    await next("control", (message) => message["mode"] === "takeover");
    tap(HUMAN_BOX_AT);
    await next("focus", (message) => message["editable"] === true);
    socket.send(JSON.stringify({ type: "text", text: "6" }));
    tap(HUMAN_SUBMIT_AT);
    await expect.poll(async () => (await signUps()).joined.length, { timeout: 30_000 }).toBe(1);
    socket.send(JSON.stringify({ type: "control", mode: "view" }));
    await next("control", (message) => message["mode"] === "view");
    socket.close();
    await device.approve(card);

    await saidAbout(text, `${SIGNED_UP}${SIGN_UP_READY}`);
    const { joined, confirmed, codes } = await signUps();
    expect(joined).toMatchObject([{ email: newLogin?.username, password: made, terms: true }]);
    expect(confirmed).toEqual([newLogin?.username]);
    for (const secret of [made, codes.at(-1) as string]) {
      const { body } = await control<{ places: string[] }>(
        "GET",
        `/traces?text=${encodeURIComponent(secret)}`,
      );
      expect(body.places).not.toContain("model");
    }
  }, 240_000);

  it("[ADR-0409] a password typed into the card is nowhere in what the model got, the chat, the stored files, the notifications or the logs", async () => {
    const written: string[] = [];
    const restore = [process.stdout, process.stderr].map((stream) => {
      const write = stream.write;
      stream.write = ((...args: Parameters<typeof write>) => {
        written.push(String(args[0]));
        return write.apply(stream, args);
      }) as typeof write;
      return () => {
        stream.write = write;
      };
    });
    try {
      const marker = randomUUID().slice(0, 8);
      const typed = ["Quartz", "Lantern", randomUUID().slice(0, 8)].join("-");
      const text = `${APP_SIGN_IN_REQUEST} ${marker}`;
      await device.send(threadId, text);
      const waiting = await runOf(text, () => true);
      const card = await handOverCardAfterSites(waiting.run.runId);
      const filled = await device.post("browser/sign-in", {
        threadId,
        values: { username: "nobody", password: typed },
      });
      expect(filled.status).toBe(200);
      expect(filled.body.toString("utf8")).not.toContain(typed);
      const said = await device.post("passwords/said", { threadId, outcome: "filled" });
      expect(said.status).toBe(200);
      await device.approve(card);
      await saidAbout(text, "");
      const traces = async (wanted: string) => {
        const { status, body } = await control<{ places: string[] }>(
          "GET",
          `/traces?text=${encodeURIComponent(wanted)}`,
        );
        expect(status, JSON.stringify(body)).toBe(200);
        return body.places;
      };
      const places = await traces(marker);
      expect(places).toContain("model");
      expect(places.some((place) => place.startsWith("payload:"))).toBe(true);
      expect((await traces(threadId)).some((place) => place.startsWith("file:"))).toBe(true);
      expect(await traces(typed)).toEqual([]);
      expect(written.filter((line) => line.includes(typed))).toEqual([]);
    } finally {
      for (const undo of restore) undo();
    }
  }, 240_000);

  it("[I-261223-xkg9] the owner's typed login still counts for its own job when another job waiting for the owner ends in between", async () => {
    const other = `${HAND_OVER_REQUEST} 另一件`;
    await device.send(threadId, other);
    const otherRun = await runOf(other, (status) => status === "completed");
    const otherCard = await pendingFor(otherRun.run.runId);
    const text = `${APP_SIGN_IN_REQUEST} 两件同时`;
    await device.send(threadId, text);
    const waiting = await runOf(text, () => true);
    const card = await handOverCardAfterSites(waiting.run.runId);
    const login = (await control<{ username: string; password: string }>("GET", "/app-sign-in"))
      .body;
    expect((await device.post("browser/sign-in", { threadId, values: login })).status).toBe(200);
    await device.approve(otherCard, "denied");
    expect(await approvalStatus(otherCard.approvalRequestId)).toBe("denied");
    await device.approve(card);
    await saidAbout(text, `${SIGNED_IN_FROM_APP}${APP_SIGN_IN_SITE}/secure`);
  }, 240_000);

  it("runs a background inbox round whose words never reach the main conversation", async () => {
    const marker = `后台记号 ${randomUUID().slice(0, 6)}`;
    const streamed: string[] = [];
    const watching = device.stream((event) => {
      const parsed = JSON.parse(event.data) as { type?: string; payload?: { text?: string } };
      if (parsed.type === "thread.execution_text") streamed.push(parsed.payload?.text ?? "");
    }, `threads/${threadId}/execution-stream`);
    expect(await watching.opened).toBe(200);
    expect((await control("POST", `/background?text=${encodeURIComponent(marker)}`)).status).toBe(
      202,
    );
    let state = "running";
    for (let attempt = 0; attempt < 600 && state === "running"; attempt += 1) {
      state = (
        await control<{ state: string }>("GET", `/background?text=${encodeURIComponent(marker)}`)
      ).body.state;
      if (state === "running") await delay(100);
    }
    expect(state).toBe("finished");
    expect(
      (await call(`${backend.controlOrigin}/arrival?text=${encodeURIComponent(marker)}`)).status,
    ).toBe(200);
    const detail = await device.thread(threadId);
    const texts = await device.texts(detail.messages.map((message) => message.contentRef));
    expect(Object.values(texts).some((text) => text.includes(marker))).toBe(false);
    expect(streamed.join("")).not.toContain(marker);

    await device.send(threadId, marker);
    const answered = await runOf(marker, (status) => status === "completed");
    expect(answerOf(answered).text).toContain(marker);
    watching.close();
    expect(streamed.join("")).toContain(marker);
  }, 120_000);

  it("attaches the file the model wrote to its answer and serves its content", async () => {
    const tag = randomUUID().slice(0, 6);
    const text = `${FILE_REQUEST} ${tag}`;
    await device.send(threadId, text);
    const done = await runOf(text, (status) => status === "completed");
    const files = answerOf(done).files;
    expect(files.map((file) => file.name)).toEqual([`e2e-${tag}.txt`]);
    const content = await device.get(`files/content/${files[0]?.fileId}`);
    expect(content.status).toBe(200);
    expect(content.body.toString("utf8")).toContain(FILE_BODY);

    const plain = `plain ${tag}`;
    await device.send(threadId, plain);
    const answered = await runOf(plain, (status) => status === "completed");
    expect(answerOf(answered).files).toEqual([]);
  }, 120_000);
});
