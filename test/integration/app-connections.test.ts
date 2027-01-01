import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createProactiveSeal } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  APP_CONNECTION_CALLBACK_HOST,
  APP_CONNECTIONS_CALLBACK_PATH,
  ProductionAppConnections,
} from "@himawari-agent/platform-node";
import {
  DeterministicIdGenerator,
  DeterministicPayloadProtector,
  ManualClock,
} from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { loopbackMcpApp } from "../fixtures/loopback-mcp-app.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-app-connections");
const AGENT_ID = createAgentId("agent-app-connections");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const ORIGIN = "https://himawari.example";
const CALLBACK = `${ORIGIN}${APP_CONNECTIONS_CALLBACK_PATH}`;
const CLIENT_ID = "Iv1.github-app";
const SECRET = "fixture";
const SCHEME = "win.example.himawari";
const NOW = "2026-11-26T08:00:00.000Z";

describe("[CONN-1] an app is connected through its remote MCP server with the owner's sign-in", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-app-connections-"));
    directories.push(stateRoot);
    const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const clock = new ManualClock(NOW);
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => clock.now(),
    });
    closers.push(() => repository.close());
    const app = loopbackMcpApp({ id: CLIENT_ID, secret: SECRET });
    await app.start();
    closers.push(() => app.stop());
    const store = repository.appConnections();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const seal = createProactiveSeal({
      payloads,
      protector: new DeterministicPayloadProtector(),
      ids: new DeterministicIdGenerator(),
    });
    const pending = repository.pendingAuthorizations();
    const restarted = async () => {
      const next = new ProductionAppConnections({
        scope,
        store,
        pending,
        seal,
        definitions: [
          {
            name: "github",
            title: "GitHub",
            serverUrl: `${app.origin}/mcp`,
            clientId: CLIENT_ID,
            clientSecret: SECRET,
            trustsReadOnlyLabels: true,
          },
        ],
        publicOrigin: ORIGIN,
        now: () => clock.now(),
      });
      await next.restore();
      return next;
    };
    const failures: { app: string | null; reason: string }[] = [];
    const connections = new ProductionAppConnections({
      scope,
      store,
      pending,
      seal,
      onFailure: (failure) => failures.push(failure),
      definitions: [
        {
          name: "github",
          title: "GitHub",
          serverUrl: `${app.origin}/mcp`,
          clientId: CLIENT_ID,
          clientSecret: SECRET,
          trustsReadOnlyLabels: true,
        },
      ],
      publicOrigin: ORIGIN,
      now: () => clock.now(),
    });
    const signIn = async (authorizationUrl: string, deny = false) => {
      const page = new URL(authorizationUrl);
      if (deny) page.searchParams.set("deny", "1");
      const answer = await fetch(page, { redirect: "manual" });
      const back = new URL(answer.headers.get("location") ?? "");
      expect(back.origin + back.pathname).toBe(CALLBACK);
      return connections.callback({
        state: back.searchParams.get("state"),
        code: back.searchParams.get("code"),
        error: back.searchParams.get("error"),
        iss: back.searchParams.get("iss"),
      });
    };
    return { app, store, payloads, connections, clock, signIn, restarted, failures };
  }

  it("signs in with PKCE and the resource parameter, keeps the tokens sealed, and calls the app's tools", async () => {
    const h = await setup();
    expect(await h.connections.list()).toEqual([
      {
        name: "github",
        title: "GitHub",
        status: "disconnected",
        account: null,
        connectedAt: null,
        added: false,
        mark: null,
        access: null,
      },
    ]);
    const started = await h.connections.begin({
      deviceId: "device-a",
      connection: "github",
      callbackScheme: SCHEME,
    });
    expect(started?.kind).toBe("browser");
    const page = new URL(started?.kind === "browser" ? started.authorizationUrl : "");
    expect(page.searchParams.get("code_challenge_method")).toBe("S256");
    expect(page.searchParams.get("resource")).toBe(`${h.app.origin}/mcp`);
    expect(page.searchParams.get("redirect_uri")).toBe(CALLBACK);
    const state = page.searchParams.get("state") ?? "";
    expect(await h.signIn(started?.kind === "browser" ? started.authorizationUrl : "")).toBe(
      `${SCHEME}://${APP_CONNECTION_CALLBACK_HOST}?state=${state}`,
    );
    expect(await h.connections.complete({ deviceId: "device-a", state })).toBe("connected");
    expect(await h.connections.list()).toEqual([
      {
        name: "github",
        title: "GitHub",
        status: "connected",
        account: null,
        connectedAt: NOW,
        added: false,
        mark: null,
        access: null,
      },
    ]);
    const record = await h.store.read({ ...scope, name: "github" });
    const token = [...h.app.access.keys()][0] ?? "missing";
    expect(JSON.stringify(record)).not.toContain(token);
    expect(await h.payloads.get(record?.tokensRef ?? "")).toBeDefined();

    const client = await h.connections.open("github");
    const tools = await client?.listTools();
    expect(tools?.tools.map(({ name }) => name)).toEqual(["get_me", "create_issue"]);
    expect(await client?.callTool({ name: "get_me", arguments: {} })).toMatchObject({
      content: [{ type: "text", text: "andy" }],
    });
    await client?.close();
    expect(h.app.calls).toEqual(["get_me"]);

    h.app.access.clear();
    const renewed = await h.connections.open("github");
    expect((await renewed?.listTools())?.tools.map(({ name }) => name)).toEqual([
      "get_me",
      "create_issue",
    ]);
    await renewed?.close();
    expect(h.app.tokenRequests.map((form) => form.get("grant_type"))).toEqual([
      "authorization_code",
      "refresh_token",
    ]);

    expect(await h.connections.disconnect("github")).toBe(true);
    expect(await h.payloads.get(record?.tokensRef ?? "")).toBeUndefined();
    expect((await h.connections.list())[0]?.status).toBe("disconnected");
    expect(await h.connections.open("github")).toBeUndefined();
  });

  it("I-270102-wpkh the phone that lost the answer asks again and hears the same one, while the first is still being worked out or after a restart", async () => {
    const h = await setup();
    const started = await h.connections.begin({
      deviceId: "device-a",
      connection: "github",
      callbackScheme: SCHEME,
    });
    const url = started?.kind === "browser" ? started.authorizationUrl : "";
    const state = new URL(url).searchParams.get("state") ?? "";
    await h.signIn(url);
    const ask = () => h.connections.complete({ deviceId: "device-a", state });
    expect(await Promise.all([ask(), ask()])).toEqual(["connected", "connected"]);
    expect(await ask()).toBe("connected");
    const after = await h.restarted();
    expect(await after.complete({ deviceId: "device-a", state })).toBe("connected");
    expect(h.app.tokenRequests).toHaveLength(1);
    expect(h.failures).toEqual([]);
  });

  it("[reverse] another device, a refusal, a replayed or forged state, an unknown app or an expired sign-in never connects", async () => {
    const h = await setup();
    const begin = async () => {
      const started = await h.connections.begin({
        deviceId: "device-a",
        connection: "github",
        callbackScheme: SCHEME,
      });
      return {
        url: started?.kind === "browser" ? started.authorizationUrl : "",
        state:
          new URL(started?.kind === "browser" ? started.authorizationUrl : "").searchParams.get(
            "state",
          ) ?? "",
      };
    };
    expect(
      await h.connections.begin({
        deviceId: "device-a",
        connection: "dropbox",
        callbackScheme: SCHEME,
      }),
    ).toBeUndefined();

    const stolen = await begin();
    await h.signIn(stolen.url);
    expect(await h.connections.complete({ deviceId: "device-b", state: stolen.state })).toBe(
      "failed",
    );

    const refused = await begin();
    await h.signIn(refused.url, true);
    expect(await h.connections.complete({ deviceId: "device-a", state: refused.state })).toBe(
      "denied",
    );

    const replayed = await begin();
    await h.signIn(replayed.url);
    expect(await h.connections.complete({ deviceId: "device-a", state: replayed.state })).toBe(
      "connected",
    );
    await h.connections.disconnect("github");
    const exchanges = h.app.tokenRequests.length;
    expect(await h.connections.complete({ deviceId: "device-a", state: replayed.state })).toBe(
      "connected",
    );
    expect(await h.connections.complete({ deviceId: "device-b", state: replayed.state })).toBe(
      "failed",
    );
    expect(h.app.tokenRequests).toHaveLength(exchanges);
    expect((await h.connections.list())[0]?.status).toBe("disconnected");

    expect(
      h.connections.callback({ state: "forged-state-000000", code: "x", error: null, iss: null }),
    ).toBeUndefined();
    expect(
      await h.connections.complete({ deviceId: "device-a", state: "forged-state-000000" }),
    ).toBe("expired");

    const late = await begin();
    await h.signIn(late.url);
    h.clock.advance(11 * 60_000);
    expect(await h.connections.complete({ deviceId: "device-a", state: late.state })).toBe(
      "expired",
    );

    expect((await h.connections.list())[0]?.status).toBe("disconnected");
    expect(h.app.calls).toEqual([]);
    expect(h.failures).toEqual([
      { app: "github", reason: "device_mismatch" },
      { app: "github", reason: "device_mismatch" },
      { app: null, reason: "state_unknown" },
      { app: "github", reason: "state_expired" },
    ]);
  });

  it("[reverse] tells the app why it did not connect: the provider refused, or the code could not be exchanged", async () => {
    const h = await setup();
    const begin = async () => {
      const started = await h.connections.begin({
        deviceId: "device-a",
        connection: "github",
        callbackScheme: SCHEME,
      });
      const url = started?.kind === "browser" ? started.authorizationUrl : "";
      return new URL(url).searchParams.get("state") ?? "";
    };

    const refused = await begin();
    h.connections.callback({ state: refused, code: null, error: "invalid_scope", iss: null });
    expect(await h.connections.complete({ deviceId: "device-a", state: refused })).toBe("refused");

    const badCode = await begin();
    h.connections.callback({
      state: badCode,
      code: "not-a-code-github-issued",
      error: null,
      iss: null,
    });
    expect(await h.connections.complete({ deviceId: "device-a", state: badCode })).toBe(
      "exchange_failed",
    );

    expect((await h.connections.list())[0]?.status).toBe("disconnected");
    expect(h.failures.map(({ reason }) => reason.split(":")[0])).toEqual([
      "provider_error",
      "exchange_threw",
    ]);
  });

  it("still connects when the server restarted during sign-in, whether GitHub had answered yet or not", async () => {
    const h = await setup();
    const begin = async () => {
      const started = await h.connections.begin({
        deviceId: "device-a",
        connection: "github",
        callbackScheme: SCHEME,
      });
      const url = started?.kind === "browser" ? started.authorizationUrl : "";
      return { url, state: new URL(url).searchParams.get("state") ?? "" };
    };
    const early = await begin();
    const late = await begin();
    const page = await fetch(late.url, { redirect: "manual" });
    const back = new URL(page.headers.get("location") ?? "");
    h.connections.callback({
      state: late.state,
      code: back.searchParams.get("code"),
      error: null,
      iss: back.searchParams.get("iss"),
    });
    await h.connections.settled();
    const after = await h.restarted();
    expect(after.owns(early.state)).toBe(true);
    expect(after.owns(late.state)).toBe(true);
    const earlyPage = await fetch(early.url, { redirect: "manual" });
    const earlyBack = new URL(earlyPage.headers.get("location") ?? "");
    expect(
      after.callback({
        state: earlyBack.searchParams.get("state"),
        code: earlyBack.searchParams.get("code"),
        error: null,
        iss: earlyBack.searchParams.get("iss"),
      }),
    ).toBe(`${SCHEME}://${APP_CONNECTION_CALLBACK_HOST}?state=${early.state}`);
    await after.settled();
    expect(await after.complete({ deviceId: "device-a", state: late.state })).toBe("connected");
    const again = await h.restarted();
    expect(await again.complete({ deviceId: "device-a", state: late.state })).toBe("connected");
    expect(await again.complete({ deviceId: "device-a", state: early.state })).toBe("connected");
    expect(h.app.tokenRequests).toHaveLength(2);
    expect(
      again.callback({ state: "forged.bm90IGEgc2NoZW1l", code: "x", error: null, iss: null }),
    ).toBeUndefined();
  });

  it("[reverse] a sign-in restored after a restart is dropped once it expired and cannot be finished by another device", async () => {
    const h = await setup();
    const started = await h.connections.begin({
      deviceId: "device-a",
      connection: "github",
      callbackScheme: SCHEME,
    });
    const url = started?.kind === "browser" ? started.authorizationUrl : "";
    const state = new URL(url).searchParams.get("state") ?? "";
    const page = await fetch(url, { redirect: "manual" });
    const back = new URL(page.headers.get("location") ?? "");
    h.connections.callback({
      state,
      code: back.searchParams.get("code"),
      error: null,
      iss: back.searchParams.get("iss"),
    });
    await h.connections.settled();
    const after = await h.restarted();
    expect(await after.complete({ deviceId: "device-b", state })).toBe("failed");
    h.clock.advance(11 * 60_000);
    const later = await h.restarted();
    expect(later.owns(state)).toBe(false);
    expect(await later.complete({ deviceId: "device-a", state })).toBe("expired");
    expect((await later.list())[0]?.status).toBe("disconnected");
  });
});
