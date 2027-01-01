import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { DeviceChatAppDetail, DeviceChatAppsPort } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Harness,
  harness,
  issueSetupCode,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  revokeDevice,
  send,
  signedRequest,
  signInDevice,
  signInRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

const LINE: DeviceChatAppDetail = {
  name: "line",
  title: "LINE",
  status: "waiting_for_owner",
  setupUrl: "https://entry.line.biz/form/entry/unverified",
  fields: [],
};

function chatAppsThatWait() {
  const calls: string[] = [];
  let begun = () => {};
  let letGo = () => {};
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const change = async (name: string) => {
    calls.push(name);
    begun();
    await gate;
  };
  const port: DeviceChatAppsPort = {
    list: async () => [{ name: "line", title: "LINE", status: "not_connected" }],
    detail: async () => LINE,
    connect: async () => {
      await change("connect");
      return { outcome: "started", app: LINE };
    },
    disconnect: async () => {
      await change("disconnect");
      return calls.length === 1 ? true : undefined;
    },
  };
  return { port, calls, started, letGo };
}

const post = (h: Harness, client: PairedClient, path: string, body: unknown, more = {}) =>
  signedRequest(h, client, {
    method: "POST",
    path: `/api/device/v1/${path}`,
    body: JSON.stringify(body),
    ...more,
  });

async function askAndLoseTheLine(
  h: Harness,
  request: ReturnType<typeof post>,
  lost: Promise<void>,
) {
  await h.app.listen({ port: 0, host: "127.0.0.1" });
  const url = new URL(request.url);
  const asking = httpRequest({
    host: "127.0.0.1",
    port: (h.app.server.address() as AddressInfo).port,
    method: request.method,
    path: url.pathname + url.search,
    headers: request.headers,
  });
  asking.on("error", () => undefined);
  asking.end(request.body);
  await lost;
  asking.destroy();
}

describe("[I-270102-wpkh] an answer lost on its way to the App is told again", () => {
  it("joins the same request while it is still being done and does it once", async () => {
    const { port, calls, started, letGo } = chatAppsThatWait();
    const h = await harness({ chatApps: port });
    const client = await pairAndConfirm(h);
    const request = post(h, client, "chat-apps/disconnect", { app: "line" });
    await askAndLoseTheLine(h, request, started);
    const again = send(h, request);
    letGo();
    const answer = await again;
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers["content-type"]).toContain("application/json");
    const third = await send(h, request);
    expect([third.statusCode, third.body]).toEqual([200, answer.body]);
    expect(calls).toEqual(["disconnect"]);
    await h.repository.close();
  });

  it("tells the same answer to a request confirmed with Face ID, without a second confirmation", async () => {
    const { port, calls, letGo } = chatAppsThatWait();
    letGo();
    const h = await harness({ chatApps: port });
    const client = await pairAndConfirm(h);
    const { challenge } = (await send(h, post(h, client, "approvals/challenge", {}))).json() as {
      challenge: string;
    };
    const request = post(
      h,
      client,
      "chat-apps/connect",
      { app: "line", fields: { channelId: "1" } },
      { nonce: challenge, confirmKey: client.confirmKeys.privateKey },
    );
    const first = await send(h, request);
    expect(first.statusCode, first.body).toBe(200);
    h.clock.advance(5 * 60_000);
    const again = await send(h, request);
    expect([again.statusCode, again.body]).toEqual([200, first.body]);
    expect(calls).toEqual(["connect"]);
    await h.repository.close();
  });

  it("repeats a refusal as it was and does a newly signed request anew", async () => {
    const { port, calls, letGo } = chatAppsThatWait();
    letGo();
    const h = await harness({ chatApps: port });
    const client = await pairAndConfirm(h);
    await send(h, post(h, client, "chat-apps/disconnect", { app: "line" }));
    const refused = post(h, client, "chat-apps/disconnect", { app: "line" });
    const first = await send(h, refused);
    expect(first.statusCode).toBeGreaterThanOrEqual(400);
    const again = await send(h, refused);
    expect([again.statusCode, again.body]).toEqual([first.statusCode, first.body]);
    expect(calls).toEqual(["disconnect", "disconnect"]);
    await h.repository.close();
  });

  it("tells nothing to a changed signature or to a device removed since", async () => {
    const { port, calls, letGo } = chatAppsThatWait();
    letGo();
    const h = await harness({ chatApps: port });
    const client = await pairAndConfirm(h);
    const request = post(h, client, "chat-apps/disconnect", { app: "line" });
    expect((await send(h, request)).statusCode).toBe(200);
    const other = post(h, client, "chat-apps/disconnect", { app: "line" });
    const forged = {
      ...other,
      headers: { ...other.headers, signature: request.headers["signature"] ?? "" },
    };
    for (const answer of [await send(h, forged), await send(h, forged)])
      expect(answer.statusCode).toBe(401);
    expect((await revokeDevice(h, client, client.revision)).status).toBe(200);
    const removed = await send(h, request);
    expect(removed.statusCode).toBe(403);
    expect(removed.json()).toMatchObject({ error: { code: "DEVICE_REVOKED" } });
    expect(calls).toEqual(["disconnect"]);
    await h.repository.close();
  });

  it("registers one device when the answer to signing in is asked for twice", async () => {
    const h = await harness();
    const { device } = signInDevice();
    const started = (
      await signInRequest(h, "setup/options", { setupCode: await issueSetupCode(h), device })
    ).json() as { flowId: string; publicKey: { challenge: string; rp: { id: string } } };
    const body = { flowId: started.flowId, credential: h.passkey.create(started.publicKey) };
    const first = await signInRequest(h, "setup/finish", body);
    expect(first.statusCode, first.body).toBe(201);
    const again = await signInRequest(h, "setup/finish", body);
    expect([again.statusCode, again.body]).toEqual([201, first.body]);
    expect(h.signedIn).toHaveLength(1);
    await h.repository.close();
  });
});
