import type { DeviceChatAppDetail, DeviceChatAppsPort } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(async () => {
  await removeDeviceHarnessDirectories();
});

const FIELDS = { channelId: "2008887771", channelSecret: "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1" };
const WAITING: DeviceChatAppDetail = {
  name: "line",
  title: "LINE",
  status: "waiting_for_owner",
  setupUrl: "https://entry.line.biz/form/entry/unverified",
  fields: [
    { name: "channelId", title: "Channel ID", secret: false },
    { name: "channelSecret", title: "Channel secret", secret: true },
  ],
  pairing: { message: "绑定 4K7Q-2MXD", expiresAt: "2026-12-22T00:10:00.000Z" },
};

function recordingChatApps() {
  const calls: unknown[] = [];
  const port: DeviceChatAppsPort = {
    list: async () => [{ name: "line", title: "LINE", status: "not_connected" }],
    detail: async (app) => (app === "line" ? WAITING : undefined),
    connect: async (app, fields) => {
      calls.push(["connect", app, fields]);
      return app === "line" ? { outcome: "started", app: WAITING } : undefined;
    },
    disconnect: async (app) => {
      calls.push(["disconnect", app]);
      return app === "line" ? true : undefined;
    },
  };
  return { port, calls };
}

async function post(
  h: Harness,
  client: PairedClient,
  path: string,
  body: unknown,
  confirmed = false,
) {
  const nonce = confirmed
    ? (
        (
          await send(
            h,
            signedRequest(h, client, {
              method: "POST",
              path: "/api/device/v1/approvals/challenge",
              body: "{}",
            }),
          )
        ).json() as { challenge: string }
      ).challenge
    : undefined;
  const response = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: `/api/device/v1/chat-apps/${path}`,
      body: JSON.stringify(body),
      ...(nonce ? { confirmKey: client.confirmKeys.privateKey, nonce } : {}),
    }),
  );
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

describe("[ADR-0388] the iPhone connects a chat app", () => {
  it("lists, reads, connects with the owner's Face ID and disconnects", async () => {
    const apps = recordingChatApps();
    const h = await harness({ chatApps: apps.port });
    const client = await pairAndConfirm(h);
    expect(await post(h, client, "list", {})).toEqual({
      status: 200,
      body: { apps: [{ name: "line", title: "LINE", status: "not_connected" }] },
    });
    expect(await post(h, client, "read", { app: "line" })).toEqual({
      status: 200,
      body: { app: WAITING },
    });
    const connected = await post(h, client, "connect", { app: "line", fields: FIELDS }, true);
    expect(connected).toEqual({ status: 200, body: { outcome: "started", app: WAITING } });
    expect(JSON.stringify(connected.body)).not.toContain(FIELDS.channelSecret);
    expect(await post(h, client, "disconnect", { app: "line" })).toEqual({
      status: 200,
      body: { disconnected: true },
    });
    expect(apps.calls).toEqual([
      ["connect", "line", FIELDS],
      ["disconnect", "line"],
    ]);
  });

  it("REVERSE: connecting without Face ID, malformed values and an app the server lacks reach nothing", async () => {
    const apps = recordingChatApps();
    const h = await harness({ chatApps: apps.port });
    const client = await pairAndConfirm(h);
    expect(await post(h, client, "connect", { app: "line", fields: FIELDS })).toEqual({
      status: 403,
      body: { code: "DEVICE_OWNER_PRESENCE_REQUIRED" },
    });
    for (const body of [
      { app: "../line", fields: FIELDS },
      { app: "line", fields: [] },
      { app: "line", fields: null },
      { app: "line", fields: { channelId: 7 } },
      { app: "line", fields: { "a b": "x" } },
      { app: "line", fields: { channelId: "x".repeat(513) } },
      { app: "line", fields: FIELDS, extra: true },
    ])
      expect((await post(h, client, "connect", body, true)).status).toBe(400);
    expect(apps.calls).toEqual([]);
    expect((await post(h, client, "read", { app: "wechat" })).status).not.toBe(200);
    expect((await post(h, client, "disconnect", { app: "wechat" })).status).not.toBe(200);
  });

  it("REVERSE: a request nobody signed is refused", async () => {
    const h = await harness({ chatApps: recordingChatApps().port });
    const response = await h.app.inject({
      method: "POST",
      url: "/api/device/v1/chat-apps/list",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.body).not.toContain("LINE");
  });
});
