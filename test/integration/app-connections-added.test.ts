import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createProactiveSeal } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  APP_CONNECTIONS_CALLBACK_PATH,
  APP_CONNECTIONS_CLIENT_METADATA_PATH,
  type AppConnectionDefinition,
  AppConnectionProfiles,
  isAllowedAppServerUrl,
  ProductionAppConnections,
  READY_APPS,
  withReadyApps,
} from "@himawari-agent/platform-node";
import {
  DeterministicIdGenerator,
  DeterministicPayloadProtector,
  ManualClock,
} from "@himawari-agent/testing";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAppConnectionRoutes } from "../../apps/agent-service/src/production-http-composition.ts";
import { type LoopbackRegistration, loopbackMcpApp } from "../fixtures/loopback-mcp-app.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-added-apps");
const AGENT_ID = createAgentId("agent-added-apps");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const ORIGIN = "https://himawari.example";
const CALLBACK = `${ORIGIN}${APP_CONNECTIONS_CALLBACK_PATH}`;
const METADATA_URL = `${ORIGIN}${APP_CONNECTIONS_CLIENT_METADATA_PATH}`;
const SCHEME = "win.example.himawari";
const NOW = "2026-11-27T02:00:00.000Z";

function logo(side: number): string {
  const head = Buffer.from("89504e470d0a1a0a0000000d4948445200000000000000000806000000", "hex");
  head.writeUInt32BE(side, 16);
  head.writeUInt32BE(side, 20);
  return `data:image/png;base64,${head.toString("base64")}`;
}

describe("[CONN-ADD-2] the owner adds any remote MCP app by its address", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup(
    app: {
      readonly registration?: LoopbackRegistration;
      readonly signIn?: boolean;
      readonly title?: string;
      readonly icons?: readonly { src: string; theme?: "light" | "dark" }[];
      readonly readOnly?: boolean;
      readonly websiteUrl?: string;
      readonly website?: Readonly<Record<string, string | Buffer>>;
    } = {},
    ready?: Omit<AppConnectionDefinition, "serverUrl">,
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-added-apps-"));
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
    const server = loopbackMcpApp({ id: "typed-client", secret: "typed-pass" }, app);
    await server.start();
    closers.push(() => server.stop());
    const store = repository.appConnections();
    const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
    const profiles = new AppConnectionProfiles({
      scope,
      store,
      now: () => clock.now(),
      fetchIcon: async (url) => {
        const file = app.website?.[url.href];
        if (file === undefined) throw new Error(`unexpected icon request ${url.href}`);
        return new Response(typeof file === "string" ? file : new Uint8Array(file));
      },
    });
    const connections = new ProductionAppConnections({
      scope,
      store,
      profiles,
      seal: createProactiveSeal({
        payloads,
        protector: new DeterministicPayloadProtector(),
        ids: new DeterministicIdGenerator(),
      }),
      definitions: ready ? [{ ...ready, serverUrl: `${server.origin}/mcp` }] : [],
      publicOrigin: ORIGIN,
      now: () => clock.now(),
      serverUrlAllowed: (url) => url.hostname === "127.0.0.1",
    });
    const signIn = async (name: string) => {
      const started = await connections.begin({
        deviceId: "device-a",
        connection: name,
        callbackScheme: SCHEME,
      });
      if (started?.kind !== "browser") return { started, outcome: undefined };
      const answer = await fetch(started.authorizationUrl, { redirect: "manual" });
      const back = new URL(answer.headers.get("location") ?? "");
      expect(back.origin + back.pathname).toBe(CALLBACK);
      const state = back.searchParams.get("state") ?? "";
      connections.callback({
        state,
        code: back.searchParams.get("code"),
        error: back.searchParams.get("error"),
        iss: back.searchParams.get("iss"),
      });
      return { started, outcome: await connections.complete({ deviceId: "device-a", state }) };
    };
    return { server, store, payloads, connections, profiles, signIn };
  }

  it("shows the app's own logo and whether it can change anything, read from the app itself, and forgets both with the app", async () => {
    const png = logo(128);
    const night = logo(129);
    const h = await setup({
      signIn: false,
      icons: [
        { src: png, theme: "light" },
        { src: night, theme: "dark" },
      ],
    });
    const added = await h.connections.add({ serverUrl: `${h.server.origin}/mcp` });
    if (added?.outcome !== "added") throw new Error("the app was not added");
    expect(added.connection).toMatchObject({ mark: null, access: null });
    await h.profiles.settled();
    expect((await h.connections.list())[0]).toMatchObject({
      mark: { light: png, dark: night },
      access: ["read", "change"],
    });
    await h.connections.remove(added.connection.name);
    expect(await h.store.listProfiles(scope)).toEqual([]);

    const plain = await setup({ signIn: false, readOnly: true });
    await plain.connections.add({ serverUrl: `${plain.server.origin}/mcp` });
    await plain.profiles.settled();
    expect((await plain.connections.list())[0]).toMatchObject({ mark: null, access: ["read"] });
  });

  it("[I-270101-fza6] replaces a tiny logo with the sharp one from the app's own website", async () => {
    const sharp = logo(192);
    const h = await setup({
      signIn: false,
      icons: [{ src: logo(24), theme: "light" }],
      websiteUrl: "https://app.example/",
      website: {
        "https://app.example/": '<head><link rel="icon" href="/logo.png"></head>',
        "https://app.example/logo.png": Buffer.from(sharp.split(",")[1] ?? "", "base64"),
      },
    });
    await h.connections.add({ serverUrl: `${h.server.origin}/mcp` });
    await h.profiles.settled();
    expect((await h.connections.list())[0]?.mark).toEqual({ light: sharp, dark: null });
  });

  it("[I-270101-fza6] shows an app's logo before it is connected, and still learns what it can change afterwards", async () => {
    const sharp = logo(192);
    const h = await setup(
      {
        registration: "preregistered",
        website: {
          "https://ready.example/": '<head><link rel="icon" href="/logo.png"></head>',
          "https://ready.example/logo.png": Buffer.from(sharp.split(",")[1] ?? "", "base64"),
        },
      },
      {
        name: "ready",
        title: "Ready",
        websiteUrl: "https://ready.example/",
        clientId: "typed-client",
        clientSecret: "typed-pass",
        trustsReadOnlyLabels: true,
      },
    );
    await h.connections.list();
    await h.profiles.settled();
    expect((await h.connections.list())[0]).toMatchObject({
      status: "disconnected",
      mark: { light: sharp, dark: null },
      access: null,
    });
    expect((await h.signIn("ready")).outcome).toBe("connected");
    await h.connections.list();
    await h.profiles.settled();
    expect((await h.connections.list())[0]).toMatchObject({
      status: "connected",
      mark: { light: sharp, dark: null },
      access: ["read", "change"],
    });
  });

  it("registers itself dynamically once, keeps the registration sealed and reuses it on the next sign-in", async () => {
    const h = await setup({ registration: "dynamic" });
    const added = await h.connections.add({ serverUrl: `${h.server.origin}/mcp` });
    expect(added.outcome).toBe("added");
    const name = added.outcome === "added" ? added.connection.name : "";
    expect(name).toMatch(/^app_[0-9a-f]{12}$/u);
    expect(added).toMatchObject({
      connection: { title: "127.0.0.1", status: "disconnected", added: true },
    });

    expect((await h.signIn(name)).outcome).toBe("connected");
    expect(h.server.registrations).toHaveLength(1);
    expect(h.server.registrations[0]).toMatchObject({
      client_name: "Himawari",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const client = await h.store.readClient({ ...scope, name });
    const sealed = await h.payloads.get(client?.clientRef ?? "");
    expect(sealed).toBeDefined();
    expect(JSON.stringify(client)).not.toContain("dyn-");

    await h.connections.disconnect(name);
    expect((await h.signIn(name)).outcome).toBe("connected");
    expect(h.server.registrations).toHaveLength(1);
    expect(new Set(h.server.authorizedClients).size).toBe(1);

    await vi.waitFor(() =>
      expect(h.connections.fieldTitles(name, "create_issue")).toEqual({ title: "Issue title" }),
    );
    expect(h.connections.fieldTitles(name, "get_me")).toEqual({});

    const tools = await h.connections.tools(name);
    expect(tools?.map(({ name: tool }) => tool)).toEqual(["create_issue", "get_me"]);
    expect((await h.connections.definition(name))?.trustsReadOnlyLabels).toBe(false);
  });

  it("uses its client ID metadata document when the sign-in server accepts one, without registering", async () => {
    const h = await setup({ registration: "metadata_document" });
    const added = await h.connections.add({ serverUrl: `${h.server.origin}/mcp`, title: "Linear" });
    const name = added.outcome === "added" ? added.connection.name : "";
    expect((await h.signIn(name)).outcome).toBe("connected");
    expect(h.server.registrations).toEqual([]);
    expect(h.server.authorizedClients).toEqual([METADATA_URL]);
    expect(h.connections.clientMetadataDocument()).toEqual({
      client_id: METADATA_URL,
      client_name: "Himawari",
      client_uri: `${ORIGIN}/`,
      redirect_uris: [CALLBACK],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect((await h.connections.list()).map(({ title }) => title)).toEqual(["Linear"]);

    const app = Fastify();
    registerAppConnectionRoutes(app, h.connections);
    const served = await app.inject({ method: "GET", url: APP_CONNECTIONS_CLIENT_METADATA_PATH });
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toContain("application/json");
    expect(served.json()).toEqual(h.connections.clientMetadataDocument());
    await app.close();
  });

  it("uses the client ID the owner typed, and connects a server that needs no sign-in with its own name", async () => {
    const typed = await setup({ registration: "none" });
    const added = await typed.connections.add({
      serverUrl: `${typed.server.origin}/mcp`,
      clientId: "typed-client",
      clientSecret: "typed-pass",
    });
    const name = added.outcome === "added" ? added.connection.name : "";
    expect((await typed.signIn(name)).outcome).toBe("connected");
    expect(typed.server.authorizedClients).toEqual(["typed-client"]);

    const open = await setup({ signIn: false, title: "Open Docs" });
    const opened = await open.connections.add({ serverUrl: `${open.server.origin}/mcp` });
    expect(opened).toMatchObject({
      outcome: "added",
      connection: { title: "Open Docs", status: "connected", added: true },
    });
    const openName = opened.outcome === "added" ? opened.connection.name : "";
    expect(await open.connections.call(openName, "get_me", {})).toMatchObject({
      content: [{ type: "text", text: "andy" }],
    });
  });

  const DRIVE = READY_APPS.find(({ name }) => name === "google_drive") as AppConnectionDefinition;

  it("[ADR-0427] an app the server has ready signs in with one tap once its client is filled in, asks for lasting access, keeps the client over a disconnect, and lets reads through without asking", async () => {
    const h = await setup({ registration: "none" }, DRIVE);
    expect(await h.connections.list()).toMatchObject([
      {
        name: "google_drive",
        titles: { en: "Google Drive" },
        status: "disconnected",
        added: false,
      },
    ]);
    const { started } = await h.signIn("google_drive");
    expect(started).toEqual({
      kind: "client_required",
      redirectUri: CALLBACK,
      serverUrl: `${h.server.origin}/mcp`,
      setupUrl: DRIVE.signIn?.clientSetupUrl,
    });

    const added = await h.connections.add({
      serverUrl: `${h.server.origin}/mcp`,
      title: "Typed name",
      clientId: "typed-client",
      clientSecret: "typed-pass",
    });
    expect(added).toMatchObject({
      outcome: "added",
      connection: { name: "google_drive", title: DRIVE.title, added: false },
    });
    expect(await h.connections.list()).toHaveLength(1);
    const signed = await h.signIn("google_drive");
    expect(signed.outcome).toBe("connected");
    const page = new URL(signed.started?.kind === "browser" ? signed.started.authorizationUrl : "");
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      access_type: "offline",
      prompt: "consent",
      scope: DRIVE.signIn?.scope,
    });
    expect(await h.connections.definition("google_drive")).toMatchObject({
      trustsReadOnlyLabels: true,
      added: false,
    });
    await h.connections.disconnect("google_drive");
    expect((await h.signIn("google_drive")).outcome).toBe("connected");
  });

  it("[ADR-0427][reverse] a ready app already in the server's own settings is not offered twice", () => {
    const own = { ...DRIVE, name: "work-drive", clientId: "own" };
    expect(withReadyApps([own])).toEqual([own]);
    expect(withReadyApps([])).toEqual(READY_APPS);
  });

  it("removing an added app deletes its tokens and its client identity", async () => {
    const h = await setup({ registration: "dynamic" });
    const added = await h.connections.add({ serverUrl: `${h.server.origin}/mcp` });
    const name = added.outcome === "added" ? added.connection.name : "";
    await h.signIn(name);
    const tokens = await h.store.read({ ...scope, name });
    const client = await h.store.readClient({ ...scope, name });
    expect(await h.connections.remove(name)).toBe(true);
    expect(await h.connections.list()).toEqual([]);
    expect(await h.payloads.get(tokens?.tokensRef ?? "")).toBeUndefined();
    expect(await h.payloads.get(client?.clientRef ?? "")).toBeUndefined();
    expect(await h.connections.open(name)).toBeUndefined();
  });

  it("[reverse] a sign-in server with no way to give Himawari a client asks the owner for one and stores nothing", async () => {
    const h = await setup({ registration: "none" });
    const added = await h.connections.add({ serverUrl: `${h.server.origin}/mcp` });
    const name = added.outcome === "added" ? added.connection.name : "";
    expect((await h.signIn(name)).started).toEqual({
      kind: "client_required",
      redirectUri: CALLBACK,
    });
    expect(await h.store.read({ ...scope, name })).toBeUndefined();
    expect(await h.store.readClient({ ...scope, name })).toBeUndefined();
    expect(h.server.authorizedClients).toEqual([]);
  });

  it("[reverse] a refused, unreachable or non-MCP address is never added, and configured apps cannot be removed", async () => {
    const h = await setup();
    for (const serverUrl of [
      "not a url",
      "http://mcp.example.com/mcp",
      "https://localhost/mcp",
      "https://10.0.0.8/mcp",
    ])
      expect(await h.connections.add({ serverUrl })).toEqual({ outcome: "invalid_address" });
    expect(await h.connections.add({ serverUrl: `${h.server.origin}/missing` })).toEqual({
      outcome: "unreachable",
    });
    expect(await h.connections.list()).toEqual([]);
    expect(await h.connections.remove("github")).toBeUndefined();
    expect(await h.connections.remove("app_000000000000")).toBeUndefined();
  });

  it("[reverse] only public https names pass the production address rule", () => {
    for (const allowed of ["https://mcp.linear.app/mcp", "https://api.githubcopilot.com/mcp/"])
      expect(isAllowedAppServerUrl(new URL(allowed))).toBe(true);
    for (const refused of [
      "http://mcp.linear.app/mcp",
      "https://user:pass@mcp.linear.app/mcp",
      "https://127.0.0.1/mcp",
      "https://[::1]/mcp",
      "https://169.254.169.254/latest",
      "https://localhost/mcp",
      "https://printer.localhost/mcp",
      "https://intranet/mcp",
      "https://mcp.linear.app/mcp#x",
    ])
      expect(isAllowedAppServerUrl(new URL(refused))).toBe(false);
  });
});
