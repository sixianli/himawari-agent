import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProductConfiguration } from "@himawari-agent/application";
import { RuntimeHealthModel } from "@himawari-agent/platform-node";
import { afterEach, describe, expect, it } from "vitest";
import { probeModelRoute } from "../src/model-route-probe.js";
import {
  ProductionServerStatusControl,
  readServerDeployment,
  readServerDisk,
  readServerHost,
  releaseDirectoryOf,
} from "../src/production-server-status-control.js";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

async function modelRoute(status: number): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.url} ${request.headers.authorization}`);
    response.writeHead(status, { "content-type": "application/json" });
    response.end('{"data":[]}');
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

function configurationFor(baseUrl: string): ProductConfiguration {
  return {
    modelDescriptors: [
      {
        ref: "deepseek-primary",
        role: "primary",
        provider: "magpie",
        api: "openai-completions",
        model: "group/himawari-main",
        baseUrl,
        secretRef: "magpie-key",
      },
    ],
    secretReferences: [{ ref: "magpie-key", version: "v1", purpose: "model-provider-auth" }],
  } as unknown as ProductConfiguration;
}

const query = { kind: "query", type: "server.status.read", payload: {} } as never;

describe("server status", () => {
  it("names the release the service runs from, whatever letters the deploy gave it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "himawari-release-"));
    roots.push(root);
    const release = path.join(root, "2026-11-30-fiftysecond");
    await mkdir(path.join(release, "lib", "agent-service"), { recursive: true });
    const file = path.join(release, "lib", "agent-service", "service-main.js");
    expect(releaseDirectoryOf(file)).toEqual({
      directory: release,
      name: "2026-11-30-fiftysecond",
    });
    const read = await readServerDeployment(file);
    expect(read?.name).toBe("2026-11-30-fiftysecond");
    if (read?.installedAt) expect(Date.parse(read.installedAt)).not.toBeNaN();
  });

  it("shows no release when the service does not run from a release directory", async () => {
    expect(releaseDirectoryOf("/home/user/himawari-agent/apps/agent-service/src/x.ts")).toBeNull();
    expect(releaseDirectoryOf("/opt/himawari/releases/2026-11-26-NOT_A_NAME/x.js")).toBeNull();
    expect(await readServerDeployment("/home/user/himawari-agent/x.ts")).toBeNull();
  });

  it("reports the space left on the disk that holds the data, and nothing for a missing folder", async () => {
    const disk = await readServerDisk(tmpdir());
    expect(disk?.totalBytes).toBeGreaterThan(0);
    expect(disk?.availableBytes).toBeLessThanOrEqual(disk?.totalBytes ?? 0);
    expect(await readServerDisk(path.join(tmpdir(), "himawari-missing-folder-xyz"))).toBeNull();
  });

  it("measures the machine it runs on: processor use, memory, uptime and when the service started", async () => {
    const host = await readServerHost({
      sampleMs: 50,
      now: () => Date.parse("2026-11-30T05:00:00Z"),
    });
    expect(host.cpuCores).toBeGreaterThan(0);
    expect(host.cpuUsedPercent).toBeGreaterThanOrEqual(0);
    expect(host.cpuUsedPercent).toBeLessThanOrEqual(100);
    expect(host.memoryTotalBytes).toBeGreaterThan(0);
    expect(host.memoryAvailableBytes).toBeLessThanOrEqual(host.memoryTotalBytes);
    expect(host.uptimeSeconds).toBeGreaterThan(0);
    expect(Date.parse(host.serviceStartedAt)).toBeLessThan(Date.parse("2026-11-30T05:00:00Z"));
  });

  it("calls the model route working only when it answers the model list with the key", async () => {
    const up = await modelRoute(200);
    const resolveSecret = async () => "route-key";
    expect(
      await probeModelRoute({ configuration: configurationFor(up.url), resolveSecret }),
    ).toEqual({
      name: "model-provider",
      required: false,
      status: "healthy",
      reasonCode: null,
    });
    expect(up.seen).toEqual(["/v1/models Bearer route-key"]);
    const refused = await modelRoute(401);
    expect(
      await probeModelRoute({ configuration: configurationFor(refused.url), resolveSecret }),
    ).toMatchObject({ status: "unavailable", reasonCode: "MODEL_ROUTE_HTTP_401" });
    const closed = await modelRoute(200);
    const closedUrl = closed.url;
    await new Promise((done) => servers.pop()?.close(done));
    expect(
      await probeModelRoute({ configuration: configurationFor(closedUrl), resolveSecret }),
    ).toMatchObject({ status: "unavailable", reasonCode: "MODEL_ROUTE_UNREACHABLE" });
  });

  it("is healthy once the model route answers, where before nothing ever checked it", async () => {
    const health = new RuntimeHealthModel({ publicMode: false, now: () => "2026-11-30T05:00:00Z" });
    health.setLive(true);
    health.setAuthorityActive(true);
    for (const name of [
      "authority",
      "schema",
      "sqlite",
      "payload-keyring",
      "memory-persistence",
      "recovery",
    ])
      health.observe({ name, required: true, status: "healthy", reasonCode: null });
    expect(health.snapshot().status).toBe("degraded");
    const up = await modelRoute(200);
    const control = new ProductionServerStatusControl({
      configuration: { ownerId: "owner" as never, agentId: "agent" as never },
      health,
      clock: { now: () => "2026-11-30T05:00:00.000Z" as never },
      deployment: async () => null,
      disk: async () => null,
      host: () => readServerHost({ sampleMs: 10 }),
      checkDependencies: async () =>
        health.observe(
          await probeModelRoute({
            configuration: configurationFor(up.url),
            resolveSecret: async () => "route-key",
          }),
        ),
    });
    const snapshot = await control.query(query);
    expect(snapshot.payload).toMatchObject({ status: "healthy" });
    await new Promise((done) => servers.pop()?.close(done));
    const down = await control.query(query);
    expect(down.payload).toMatchObject({ status: "degraded" });
    expect(
      (
        down.payload as unknown as { dependencies: { name: string; reasonCode: string | null }[] }
      ).dependencies.find(({ name }) => name === "model-provider"),
    ).toMatchObject({ reasonCode: "MODEL_ROUTE_UNREACHABLE" });
  });

  it("passes on when a part started failing, when its alert went out and which judgments stopped, and nothing for parts without them", async () => {
    const control = new ProductionServerStatusControl({
      configuration: { ownerId: "owner" as never, agentId: "agent" as never },
      health: {
        authenticatedSnapshot: () => ({
          live: true,
          ready: true,
          status: "degraded",
          dependencies: [
            { name: "authority", required: true, status: "healthy", reasonCode: null },
            {
              name: "model-provider",
              required: false,
              status: "unavailable",
              reasonCode: "MODEL_SERVICE_REFUSED_403",
              since: "2026-11-26T07:27:00.000Z",
              alertedAt: "2026-11-26T07:32:00.000Z",
            },
            {
              name: "judgment",
              required: false,
              status: "degraded",
              reasonCode: "JUDGMENT_TIMED_OUT",
              affected: ["recallPick"],
            },
          ],
        }),
      },
      clock: { now: () => "2026-11-26T08:00:00.000Z" as never },
      deployment: async () => null,
      disk: async () => null,
      host: () => Promise.reject(new Error("boom")),
    });
    const snapshot = await control.query(query);
    expect((snapshot.payload as unknown as { dependencies: unknown[] }).dependencies).toEqual([
      {
        name: "authority",
        required: true,
        status: "healthy",
        reasonCode: null,
        since: null,
        alertedAt: null,
        affected: [],
      },
      {
        name: "model-provider",
        required: false,
        status: "unavailable",
        reasonCode: "MODEL_SERVICE_REFUSED_403",
        since: "2026-11-26T07:27:00.000Z",
        alertedAt: "2026-11-26T07:32:00.000Z",
        affected: [],
      },
      {
        name: "judgment",
        required: false,
        status: "degraded",
        reasonCode: "JUDGMENT_TIMED_OUT",
        since: null,
        alertedAt: null,
        affected: ["recallPick"],
      },
    ]);
  });

  it("still answers when reading the release, the disk or the machine fails", async () => {
    const control = new ProductionServerStatusControl({
      configuration: { ownerId: "owner" as never, agentId: "agent" as never },
      health: {
        authenticatedSnapshot: () => ({
          live: true,
          ready: true,
          status: "healthy",
          dependencies: [
            { name: "authority", required: true, status: "healthy", reasonCode: null },
          ],
        }),
      },
      clock: { now: () => "2026-11-26T08:00:00.000Z" as never },
      deployment: () => Promise.reject(new Error("boom")),
      disk: () => Promise.reject(new Error("boom")),
      host: () => Promise.reject(new Error("boom")),
      checkDependencies: () => Promise.reject(new Error("boom")),
    });
    const snapshot = await control.query(query);
    expect(snapshot.payload).toMatchObject({
      deployment: null,
      disk: null,
      host: null,
      ready: true,
    });
  });
  it("[memory-background-health] carries the background memory upkeep detail, and none when it cannot be read", async () => {
    const detail = {
      state: "backlog",
      since: "2026-12-14T03:28:00.000Z",
      alertedAt: null,
      checkEveryMs: 60_000,
      lateAfterMs: 120_000,
      lastPassAt: "2026-12-14T03:31:00.000Z",
      nextPassAt: null,
      working: "memory-cascade",
      workingSince: "2026-12-14T03:31:00.000Z",
      queue: [
        {
          name: "memory-cascade",
          count: 3,
          oldestAt: "2026-12-14T03:28:00.000Z",
          more: false,
          late: true,
        },
      ],
      dream: null,
      retries: [],
      completedLastDay: 11,
      gaveUpLastDay: 0,
      gaveUpAfterAttempts: 3,
      checkedAt: "2026-12-14T03:31:30.000Z",
    } as const;
    const options = {
      configuration: { ownerId: "owner" as never, agentId: "agent" as never },
      health: {
        authenticatedSnapshot: () => ({
          live: true,
          ready: true,
          status: "healthy" as const,
          dependencies: [],
        }),
      },
      clock: { now: () => "2026-12-14T03:31:30.000Z" as never },
      deployment: async () => null,
      disk: async () => null,
      host: () => Promise.reject(new Error("boom")),
    };
    const shown = await new ProductionServerStatusControl({
      ...options,
      memoryBackground: async () => detail,
    }).query(query);
    expect((shown.payload as unknown as { memoryBackground: unknown }).memoryBackground).toEqual(
      detail,
    );
    const failing = await new ProductionServerStatusControl({
      ...options,
      memoryBackground: () => Promise.reject(new Error("MEMORY_STORE_BUSY")),
    }).query(query);
    expect(
      (failing.payload as unknown as { memoryBackground: unknown }).memoryBackground,
    ).toBeNull();
    const absent = await new ProductionServerStatusControl(options).query(query);
    expect(
      (absent.payload as unknown as { memoryBackground: unknown }).memoryBackground,
    ).toBeNull();
  });
});
