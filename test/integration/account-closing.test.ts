import { generateKeyPairSync } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { createProactiveSeal, type ProductConfiguration } from "@himawari-agent/application";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  AccountDeletion,
  GOOGLE_REVOKE_ENDPOINT,
  initializeStateRoot,
  readAccountDeletion,
} from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { startClosedAccountRuntime } from "../../apps/agent-service/src/closed-account-runtime.ts";
import {
  ProductionChatAppConnections,
  productionChatAppAdapters,
} from "../../apps/agent-service/src/production-chat-app-connections.ts";
import {
  agentId,
  authority,
  type Harness,
  harness,
  ownerId,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
  signInDevice,
} from "../fixtures/device-api-harness.ts";

const REVOKE_URL = "https://notes.example/oauth/revoke";
const NOTES = { access_token: "at-notes", refresh_token: "rt-notes" };
const NOW = "2026-11-12T00:00:00.000Z";
const ERASE_AT = "2026-11-19T00:00:00.000Z";
const running: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of running.splice(0)) await stop();
  await removeDeviceHarnessDirectories();
});

async function closeAccount(h: Harness, client: PairedClient, confirmed: boolean) {
  const challenge = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/approvals/challenge",
      body: "{}",
    }),
  );
  return send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/account/close",
      body: "{}",
      ...(confirmed
        ? {
            confirmKey: client.confirmKeys.privateKey,
            nonce: (challenge.json() as { challenge: string }).challenge,
          }
        : {}),
    }),
  );
}

async function stoppedHarness() {
  const closed: string[] = [];
  const h = await harness({ onAccountClosed: () => closed.push("closed") });
  const phone = await pairAndConfirm(h);
  const mac = await pairAndConfirm(h, "Andy Mac", "mac");
  return { h, phone, mac, closed };
}

async function startClosed(
  h: Harness,
  {
    configuration,
    ...options
  }: {
    readonly fetch?: typeof fetch;
    readonly checkMs?: number;
    readonly configuration?: object;
  } = {},
) {
  await h.app.close();
  await h.repository.close();
  const layout = await initializeStateRoot(h.stateRoot);
  await mkdir(layout.data, { recursive: true });
  await copyFile(
    path.join(h.stateRoot, "product.sqlite"),
    path.join(layout.data, "product.sqlite"),
  );
  const restored: string[] = [];
  const events: string[] = [];
  const output = {
    write: (text: string) => {
      events.push(text);
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  const runtime = await startClosedAccountRuntime({
    configuration: {
      stateRoot: h.stateRoot,
      runtimeDirectory: layout.runtime,
      deploymentId: authority.deploymentId,
      ownerId,
      agentId,
      publicOrigin: h.origin,
      http: { listenHost: "127.0.0.1", listenPort: 0 },
      secretReferences: [],
      ...configuration,
    } as unknown as ProductConfiguration,
    protector: h.protector,
    resolveSecret: async () => "",
    clock: h.clock,
    ids: { next: (scope) => `${scope}:closed` },
    output,
    errorOutput: output,
    onRestored: () => restored.push("restored"),
    ...options,
  });
  running.push(() => runtime.stop());
  const ask = (method: "GET" | "POST", url: string, body?: unknown) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const request = httpRequest(
        new URL(url, runtime.listenAddress),
        {
          method,
          headers: {
            host: new URL(h.origin).host,
            ...(payload ? { "content-type": "application/json" } : {}),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.once("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>,
            }),
          );
        },
      );
      request.once("error", reject);
      request.end(payload);
    });
  const signIn = async () => {
    const started = await ask("POST", "/api/device/v1/sign-in/options", {
      device: signInDevice().device,
    });
    expect(started.status).toBe(200);
    const flow = started.body as {
      flowId: string;
      publicKey: { challenge: string; rpId: string };
    };
    return ask("POST", "/api/device/v1/sign-in/finish", {
      flowId: flow.flowId,
      credential: h.passkey.get(flow.publicKey),
    });
  };
  return { runtime, layout, ask, signIn, restored, events };
}

async function devicesOf(h: Harness) {
  const repository = await SqliteProductStateRepository.open({
    stateRoot: h.stateRoot,
    databasePath: path.join(h.stateRoot, "data", "product.sqlite"),
    minimumFreeBytes: 0,
  });
  try {
    return await repository.pairedDevices().listDevices({ ownerId, agentId });
  } finally {
    await repository.close();
  }
}

async function connectNotesApp(h: Harness) {
  const scope = { ownerId, agentId };
  const store = h.repository.appConnections();
  const seal = createProactiveSeal({
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    ids: { next: (kind) => `${kind}:notes` },
  });
  await store.addApp({
    ...scope,
    name: "app_notes",
    title: "Notes",
    serverUrl: "https://notes.example/mcp",
    now: NOW,
  });
  await store.save({
    ...scope,
    name: "app_notes",
    tokensRef: await seal.seal({
      ...scope,
      at: NOW,
      text: JSON.stringify({
        tokens: NOTES,
        discovery: {
          authorizationServerUrl: "https://notes.example",
          authorizationServerMetadata: { revocation_endpoint: REVOKE_URL },
        },
      }),
    }),
    status: "connected",
    connectedAt: NOW,
    now: NOW,
  });
}

async function connectLine(h: Harness) {
  const scope = { ownerId, agentId };
  let sealed = 0;
  await new ProductionChatAppConnections({
    scope,
    adapters: productionChatAppAdapters(),
    store: h.repository.chatApps(),
    seal: createProactiveSeal({
      payloads: h.repository.payloadStore(ownerId, agentId),
      protector: h.protector,
      ids: { next: (kind) => `${kind}:line-${++sealed}` },
    }),
    publicOrigin: h.origin,
    now: () => NOW,
  }).save(
    "line",
    "connected",
    { account: { channelId: "1234567890" }, owner: "line-user", pairing: null },
    NOW,
  );
}

async function chatAppsOf(h: Harness) {
  const repository = await SqliteProductStateRepository.open({
    stateRoot: h.stateRoot,
    databasePath: path.join(h.stateRoot, "data", "product.sqlite"),
    minimumFreeBytes: 0,
  });
  try {
    return (await repository.chatApps().listConnections({ ownerId, agentId })).map(
      ({ app }) => app,
    );
  } finally {
    await repository.close();
  }
}

async function connectGmail(h: Harness) {
  const scope = { ownerId, agentId };
  let sealed = 0;
  const seal = createProactiveSeal({
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    ids: { next: (kind) => `${kind}:gmail-${++sealed}` },
  });
  await h.repository.proactive().saveConnection({
    ...scope,
    connection: {
      source: "gmail",
      accountRef: await seal.seal({ ...scope, at: NOW, text: "someone@example.com" }),
      tokenRef: await seal.seal({ ...scope, at: NOW, text: "gmail-refresh" }),
      cursor: null,
      status: "connected",
      connectedAt: NOW,
      updatedAt: NOW,
    },
  });
}

describe("[ADR-0375] closing the account", () => {
  it("says when it would be gone, closes only with Face ID, and changes nothing before that", async () => {
    const { h, phone, closed } = await stoppedHarness();
    const page = await send(
      h,
      signedRequest(h, phone, { method: "GET", path: "/api/device/v1/account" }),
    );
    expect(page.json()).toEqual({ eraseAt: ERASE_AT, lockedBackupsGoneAt: null });
    const refused = await closeAccount(h, phone, false);
    expect(refused.statusCode).toBe(403);
    expect(await readAccountDeletion(h.stateRoot)).toEqual({ closing: null, erasedAt: null });
    expect(closed).toEqual([]);

    const accepted = await closeAccount(h, phone, true);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toEqual({ eraseAt: ERASE_AT, lockedBackupsGoneAt: null });
    expect(closed).toEqual(["closed"]);
    expect((await readAccountDeletion(h.stateRoot)).closing).toMatchObject({
      requestedAt: NOW,
      eraseAt: ERASE_AT,
      erasingSince: null,
    });
    await h.repository.close();
  });

  it("[ADR-0441] says by when the locked backups are gone too, before closing and after erasing", async () => {
    const { h, phone } = await stoppedHarness();
    const ask = async (path: string) =>
      (await send(h, signedRequest(h, phone, { method: "GET", path }))).json();
    const file = path.join(h.stateRoot, "locked-backups.json");
    await writeFile(file, '{"goneWithinDays": 30}');
    expect(await ask("/api/device/v1/account")).toEqual({
      eraseAt: ERASE_AT,
      lockedBackupsGoneAt: "2026-12-19T00:00:00.000Z",
    });
    const account = new AccountDeletion({ stateRoot: h.stateRoot, now: () => new Date(NOW) });
    const erased = (erasedAt: string) =>
      writeFile(
        path.join(h.stateRoot, "account-deletion.json"),
        JSON.stringify({ format: 1, closing: null, erasedAt }),
      );
    await erased("2026-11-11T00:00:00.000Z");
    expect((await account.publicStatus()).lockedBackupsGoneAt).toBe("2026-12-11T00:00:00.000Z");
    await erased("2026-10-01T00:00:00.000Z");
    expect((await account.publicStatus()).lockedBackupsGoneAt).toBeNull();
    await writeFile(file, '{"goneWithinDays": 0}');
    await expect(account.preview()).rejects.toThrow("LOCKED_BACKUPS_FILE_INVALID");
    await h.repository.close();
  });

  it("signs every device out, answers nothing but sign-in, and a passkey brings it all back", async () => {
    const { h, phone } = await stoppedHarness();
    await closeAccount(h, phone, true);
    h.clock.set("2026-11-18T23:59:00.000Z");
    const closed = await startClosed(h);
    const info = await closed.ask("GET", "/api/device/v1/sign-in");
    expect(info.body).toMatchObject({
      account: {
        closing: { eraseAt: ERASE_AT, erasing: false },
        erasedAt: null,
        lockedBackupsGoneAt: null,
      },
    });
    for (const url of ["/api/device/v1/config", "/api/mcp/v1", "/api/device/v1/stream"])
      expect(await closed.ask("GET", url)).toMatchObject({
        status: 410,
        body: { error: { code: "DEVICE_ACCOUNT_CLOSED" } },
      });
    expect((await closed.ask("GET", "/health/ready")).status).toBe(200);
    expect(closed.restored).toEqual([]);

    expect((await closed.signIn()).status).toBe(200);
    expect(closed.restored).toEqual(["restored"]);
    expect(await readAccountDeletion(h.stateRoot)).toEqual({ closing: null, erasedAt: null });
    await closed.runtime.stop();
    expect((await devicesOf(h)).map(({ name, status }) => [name, status]).sort()).toEqual([
      ["Andy Mac", "revoked"],
      ["Andy iPhone", "active"],
      ["Andy iPhone", "revoked"],
    ]);
  });

  it("after seven days takes no more sign-ins and hands over only once the apps are revoked", async () => {
    const { h, phone } = await stoppedHarness();
    await connectNotesApp(h);
    await closeAccount(h, phone, true);
    h.clock.set("2026-11-19T00:00:01.000Z");
    const asked: { url: string; token: string | null }[] = [];
    let status = 503;
    const closed = await startClosed(h, {
      checkMs: 20,
      fetch: async (url, init) => {
        asked.push({
          url: String(url),
          token: new URLSearchParams(String(init?.body)).get("token"),
        });
        return new Response(null, { status });
      },
    });
    await expect.poll(() => asked.length).toBeGreaterThan(1);
    const waiting = await readAccountDeletion(h.stateRoot);
    expect(waiting.closing).toMatchObject({
      erasingSince: "2026-11-19T00:00:01.000Z",
      appsDisconnectedAt: null,
    });
    expect(await closed.signIn()).toMatchObject({
      status: 410,
      body: { error: { code: "DEVICE_ACCOUNT_ERASING" } },
    });
    expect(closed.restored).toEqual([]);

    status = 200;
    await expect
      .poll(async () => (await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt)
      .toBe("2026-11-19T00:00:01.000Z");
    expect(new Set(asked.map(({ url }) => url))).toEqual(new Set([REVOKE_URL]));
    expect(asked.slice(-2).map(({ token }) => token)).toEqual([
      NOTES.refresh_token,
      NOTES.access_token,
    ]);
  });

  it("tells Google to forget the Gmail permission and drops its token", async () => {
    const { h, phone } = await stoppedHarness();
    await connectGmail(h);
    await closeAccount(h, phone, true);
    h.clock.set("2026-11-19T00:00:01.000Z");
    const asked: string[] = [];
    const closed = await startClosed(h, {
      checkMs: 20,
      fetch: async (url, init) => {
        asked.push(`${String(url)} ${new URLSearchParams(String(init?.body)).get("token")}`);
        return new Response(null, { status: 200 });
      },
    });
    await expect
      .poll(async () => (await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt)
      .toBe("2026-11-19T00:00:01.000Z");
    expect(asked).toEqual([`${GOOGLE_REVOKE_ENDPOINT} gmail-refresh`]);
    await closed.runtime.stop();
    const repository = await SqliteProductStateRepository.open({
      stateRoot: h.stateRoot,
      databasePath: path.join(h.stateRoot, "data", "product.sqlite"),
      minimumFreeBytes: 0,
    });
    const left = await repository
      .proactive()
      .listConnections({ ownerId, agentId, source: "gmail" });
    await repository.close();
    expect(left).toEqual([]);
  });

  it("keeps LINE for someone who comes back, and forgets its keys once the seven days are over", async () => {
    const { h, phone } = await stoppedHarness();
    await connectLine(h);
    await closeAccount(h, phone, true);
    const closed = await startClosed(h, { checkMs: 20 });
    expect(
      (await closed.ask("POST", "/api/chat-apps/v1/line/webhook", { events: [] })).status,
    ).toBe(410);
    await closed.runtime.stop();
    expect(await chatAppsOf(h)).toEqual(["line"]);

    h.clock.set("2026-11-19T00:00:01.000Z");
    const erasing = await startClosed(h, { checkMs: 20 });
    await expect
      .poll(async () => (await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt)
      .toBe("2026-11-19T00:00:01.000Z");
    await erasing.runtime.stop();
    expect(await chatAppsOf(h)).toEqual([]);
  });

  it("takes its own hooks off GitHub and uninstalls itself there, however long GitHub was away", async () => {
    const { h, phone } = await stoppedHarness();
    await mkdir(path.join(h.stateRoot, "secrets"), { recursive: true, mode: 0o700 });
    await writeFile(
      path.join(h.stateRoot, "secrets", "projects-github.v1"),
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
        type: "pkcs8",
        format: "pem",
      }),
      { mode: 0o600 },
    );
    await closeAccount(h, phone, true);
    h.clock.set("2026-11-19T00:00:01.000Z");
    const hooks = [
      { id: 1, config: { url: "https://ci.example/hook" } },
      { id: 2, config: { url: `${h.origin}/api/github/events` } },
    ];
    let installations = [{ id: 77 }];
    let away = true;
    const removed: string[] = [];
    const closed = await startClosed(h, {
      checkMs: 20,
      configuration: {
        secretReferences: [
          { ref: "projects-github", version: "v1", purpose: "projects-github", scope: "agent" },
        ],
        runPolicy: {
          projectsGithub: {
            secretRef: "projects-github",
            appId: "4242",
            requestTimeoutSeconds: 5,
          },
        },
      },
      fetch: async (target, init) => {
        if (away) throw new TypeError("fetch failed");
        const { pathname } = new URL(String(target));
        if (init?.method === "DELETE") {
          removed.push(pathname);
          if (pathname === "/app/installations/77") installations = [];
          return new Response(null, { status: pathname.startsWith("/app/") ? 202 : 204 });
        }
        if (pathname === "/app/installations") return Response.json(installations);
        if (pathname === "/app/installations/77/access_tokens")
          return Response.json(
            { token: "short-lived", expires_at: "2026-11-19T01:00:00.000Z" },
            { status: 201 },
          );
        if (pathname === "/installation/repositories")
          return Response.json({ repositories: [{ full_name: "andy/ledger" }] });
        return Response.json(pathname === "/repos/andy/ledger/hooks" ? hooks : null);
      },
    });
    await expect
      .poll(() => closed.events.some((line) => line.includes("account.app_revoke_retry")))
      .toBe(true);
    expect((await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt).toBeNull();
    away = false;
    await expect
      .poll(async () => (await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt)
      .toBe("2026-11-19T00:00:01.000Z");
    expect(removed).toEqual(["/repos/andy/ledger/hooks/2", "/app/installations/77"]);
  });

  it("stops waiting for an app that cannot be reached after a day", async () => {
    const { h, phone } = await stoppedHarness();
    await connectNotesApp(h);
    await closeAccount(h, phone, true);
    h.clock.set("2026-11-19T00:00:01.000Z");
    const closed = await startClosed(h, {
      checkMs: 20,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect
      .poll(() => closed.events.some((line) => line.includes("account.app_revoke_retry")))
      .toBe(true);
    expect((await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt).toBeNull();
    h.clock.set("2026-11-20T00:00:02.000Z");
    await expect
      .poll(async () => (await readAccountDeletion(h.stateRoot)).closing?.appsDisconnectedAt)
      .toBe("2026-11-20T00:00:02.000Z");
    expect(closed.events.some((line) => line.includes('"appsNotReached":1'))).toBe(true);
  });
});
