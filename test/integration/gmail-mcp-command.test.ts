import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createProactiveSeal, GMAIL_SOURCE, PROACTIVE_SOURCES } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  CONFIGURATION_SCHEMA_VERSION,
  EnvelopePayloadProtector,
  RestrictedSecretFileSource,
} from "@himawari-agent/platform-node";
import { DeterministicIdGenerator } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { runGmailCommand } from "../../apps/admin-cli/src/gmail-command.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-gmail-probe");
const AGENT_ID = createAgentId("agent-gmail-probe");
const NOW = "2026-12-17T03:00:00.000Z";
const STORED_GRANT = "stored-grant-value-1";
const MINTED = "minted-grant-value-2";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function model(ref: string, role: "primary" | "embedding") {
  return role === "embedding"
    ? {
        ref,
        role,
        provider: "provider-local",
        model: ref,
        version: "snapshot-1",
        capabilities: ["embedding"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        dimensions: 1536,
        disclosure: "local_only",
        secretRef: null,
      }
    : {
        ref,
        role,
        provider: "provider-local",
        model: ref,
        version: "snapshot-1",
        priority: 1,
        name: "Primary fixture",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        capabilities: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 8192,
        maxTokens: 1024,
        disclosure: "local_only",
        secretRef: null,
      };
}

async function googleStub() {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const reply = (status: number, json: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(json));
      };
      if (request.url === "/token") {
        const form = new URLSearchParams(text);
        seen.push(`token:${form.get("grant_type")}:${form.get("refresh_token")}`);
        return reply(200, { access_token: MINTED, expires_in: 3600 });
      }
      if (request.url === "/tokeninfo") {
        seen.push(`tokeninfo:${new URLSearchParams(text).get("access_token")}`);
        return reply(200, {
          scope:
            "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
        });
      }
      const body = JSON.parse(text) as Record<string, unknown>;
      seen.push(`${request.url}:${String(body["method"])}:${request.headers.authorization}`);
      if (request.url === "/mcp/v1self")
        return reply(403, {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: `Gmail MCP has not been used in project 123 for ${MINTED}`,
            details: [{ reason: "SERVICE_DISABLED" }],
          },
        });
      if (request.url === "/mcp/v1scope" && body["method"] === "tools/list") {
        response.writeHead(403, {
          "content-type": "text/html; charset=UTF-8",
          "www-authenticate": `Bearer realm="https://accounts.google.com/", error="insufficient_scope", scope="https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify", error_description="token ${MINTED} lacks a scope"`,
        });
        return response.end("<html>Forbidden for Mia</html>");
      }
      if (body["method"] === "initialize")
        return reply(200, {
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
        });
      if (body["method"] === "tools/list")
        return reply(200, {
          jsonrpc: "2.0",
          id: 2,
          result: {
            tools: [
              {
                name: "search_threads",
                annotations: { readOnlyHint: true },
                inputSchema: {
                  type: "object",
                  properties: { query: {}, pageSize: {}, pageToken: {} },
                },
              },
              {
                name: "send_message",
                annotations: { readOnlyHint: false, destructiveHint: false },
                inputSchema: { type: "object", properties: { to: {}, body: {} }, required: ["to"] },
              },
            ],
          },
        });
      if (body["method"] === "tools/call")
        return reply(200, {
          jsonrpc: "2.0",
          id: 3,
          result: {
            content: [{ type: "text", text: "Subject: dinner with Mia" }],
            structuredContent: { threads: [{ id: "t1", snippet: "dinner with Mia" }] },
          },
        });
      return reply(202, {});
    });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const route: typeof fetch = (input, init) => {
    const url = String(input);
    const mapped = url.startsWith("https://oauth2.googleapis.com/token") ? `${origin}/token` : url;
    return fetch(mapped, init);
  };
  return { origin, seen, route };
}

async function prepare(email: string) {
  const root = await mkdtemp(path.join(tmpdir(), "himawari-gmail-probe-"));
  roots.push(root);
  const stateRoot = path.join(root, "state");
  const data = path.join(stateRoot, "data");
  await mkdir(data, { recursive: true });
  const secretDirectory = path.join(root, "secrets");
  await mkdir(secretDirectory, { mode: 0o700 });
  await writeFile(path.join(secretDirectory, "payload-kek.v1"), "11".repeat(32), { mode: 0o600 });
  await writeFile(path.join(secretDirectory, "google-client.v1"), "client-value-3\n", {
    mode: 0o600,
  });
  const databasePath = path.join(data, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: data,
    databasePath,
    minimumFreeBytes: 0,
    now: () => NOW,
    proactiveSources: PROACTIVE_SOURCES.definitions.map(({ name, safetyLimits }) => ({
      name,
      safetyLimits,
    })),
  });
  try {
    const seal = createProactiveSeal({
      payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
      protector: new EnvelopePayloadProtector({
        keys: new RestrictedSecretFileSource(secretDirectory),
        activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
      }),
      ids: new DeterministicIdGenerator(),
    });
    const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
    await repository.proactive().saveConnection({
      ...scope,
      connection: {
        source: GMAIL_SOURCE.name,
        accountRef: await seal.seal({ ...scope, text: email, at: NOW }),
        tokenRef: await seal.seal({ ...scope, text: STORED_GRANT, at: NOW }),
        cursor: "cursor-1",
        status: "connected",
        connectedAt: NOW,
        updatedAt: NOW,
      },
    });
  } finally {
    await repository.close();
  }
  const configurationPath = path.join(root, "configuration.json");
  await writeFile(
    configurationPath,
    `${JSON.stringify({
      schemaVersion: CONFIGURATION_SCHEMA_VERSION,
      deploymentId: "deployment-gmail-probe",
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      stateRoot,
      runtimeDirectory: path.join(stateRoot, "runtime"),
      cacheDirectory: path.join(stateRoot, "cache"),
      publicOrigin: "http://127.0.0.1",
      publicMode: false,
      modelDescriptors: [model("model-primary", "primary"), model("model-embedding", "embedding")],
      memory: { version: "3.3.1", storagePath: path.join(data, "memory"), dimensions: 1536 },
      repositoryAllowlistRefs: [],
      secretReferences: [
        { ref: "payload-kek", version: "v1", purpose: "payload-encryption", scope: "agent" },
        { ref: "google-client", version: "v1", purpose: "google-oauth-client", scope: "agent" },
      ],
      concurrency: { totalRuns: 1, foregroundReserved: 1, perCategory: {} },
      deadlines: { runMs: 1_000, workerRequestMs: 1_000, providerRequestMs: 1_000 },
      runPolicy: {
        memoryLimit: 10,
        version: "policy-1",
        proactive: {
          modelRef: "model-primary",
          gmail: {
            clientId: "client-1.apps.googleusercontent.com",
            clientSecretRef: "google-client",
          },
        },
      },
    })}\n`,
    { mode: 0o600 },
  );
  return { configurationPath, secretDirectory };
}

describe("[GMCP-2] the admin Gmail MCP probe", () => {
  useSqliteContractExecution("direct");

  it("refreshes the stored Gmail token, lists Google's MCP tools and reads one search result's shape, never the mail or the tokens", async () => {
    const google = await googleStub();
    const { configurationPath, secretDirectory } = await prepare("andy@gmail.com");
    const result = await runGmailCommand(
      ["gmail", "mcp-probe", "--config", configurationPath, "--secret-dir", secretDirectory],
      {
        fetch: google.route,
        tokenInfoEndpoint: `${google.origin}/tokeninfo`,
        endpoints: [`${google.origin}/mcp/v1`, `${google.origin}/mcp/v1self`],
      },
    );
    expect(result).toMatchObject({
      command: "gmail.mcp-probe",
      accounts: [
        {
          isDefault: true,
          status: "connected",
          accountKind: "consumer_gmail",
          scopes: [
            "https://www.googleapis.com/auth/gmail.readonly",
            "https://www.googleapis.com/auth/gmail.compose",
          ],
          endpoints: [
            {
              step: "done",
              outcome: "ok",
              protocolVersion: "2025-06-18",
              serverCapabilities: ["tools"],
              tools: [
                {
                  name: "search_threads",
                  readOnly: true,
                  destructive: null,
                  parameters: ["query", "pageSize", "pageToken"],
                  required: [],
                },
                {
                  name: "send_message",
                  readOnly: false,
                  destructive: false,
                  parameters: ["to", "body"],
                  required: ["to"],
                },
              ],
              sampleCall: {
                tool: "search_threads",
                arguments: ["query", "pageSize"],
                isError: false,
                contentTypes: ["text"],
                structuredKeys: ["threads"],
                firstListLength: 1,
              },
            },
            {
              step: "initialize",
              status: 403,
              outcome: "http_error",
              errorWord: "PERMISSION_DENIED",
              errorReasons: ["SERVICE_DISABLED"],
              tools: [],
            },
          ],
        },
      ],
    });
    expect(google.seen).toContain(`token:refresh_token:${STORED_GRANT}`);
    expect(google.seen).toContain(`/mcp/v1:tools/call:Bearer ${MINTED}`);
    const printed = JSON.stringify(result);
    for (const leaked of [
      STORED_GRANT,
      MINTED,
      "client-value-3",
      "andy@gmail.com",
      "Mia",
      "project 123",
    ])
      expect(printed).not.toContain(leaked);
  });

  it("says which scopes Google asks for when it refuses the tool list, without the body or the token", async () => {
    const google = await googleStub();
    const { configurationPath, secretDirectory } = await prepare("andy@gmail.com");
    const result = await runGmailCommand(
      ["gmail", "mcp-probe", "--config", configurationPath, "--secret-dir", secretDirectory],
      {
        fetch: google.route,
        tokenInfoEndpoint: `${google.origin}/tokeninfo`,
        endpoints: [`${google.origin}/mcp/v1scope`],
      },
    );
    expect(result).toMatchObject({
      accounts: [
        {
          endpoints: [
            {
              step: "tools_list",
              status: 403,
              outcome: "http_error",
              protocolVersion: "2025-06-18",
              refusal: {
                challenge: "insufficient_scope",
                scopes: ["gmail.readonly", "gmail.modify"],
                bodyType: "text/html",
                bodyBytes: 30,
              },
            },
          ],
        },
      ],
    });
    const printed = JSON.stringify(result);
    for (const leaked of [MINTED, "Mia", "lacks a scope"]) expect(printed).not.toContain(leaked);
  });

  it("[reverse] a Workspace address is not reported as a consumer Gmail account", async () => {
    const google = await googleStub();
    const { configurationPath, secretDirectory } = await prepare("andy@siyi.win");
    const result = (await runGmailCommand(
      ["gmail", "mcp-probe", "--config", configurationPath, "--secret-dir", secretDirectory],
      {
        fetch: google.route,
        tokenInfoEndpoint: `${google.origin}/tokeninfo`,
        endpoints: [`${google.origin}/mcp/v1`],
      },
    )) as { accounts: { accountKind: string }[] };
    expect(result.accounts.map(({ accountKind }) => accountKind)).toEqual(["other_domain"]);
  });

  it("[reverse] relative paths are refused before anything is read", async () => {
    await expect(
      runGmailCommand(["gmail", "mcp-probe", "--config", "config.json", "--secret-dir", "/s"]),
    ).rejects.toThrow("GMAIL_ARGUMENT_INVALID");
  });
});
