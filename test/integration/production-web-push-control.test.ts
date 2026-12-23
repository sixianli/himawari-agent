import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  type GatewayV2Command,
  type GatewayV2Query,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionWebPushControl } from "../../apps/agent-service/src/production-web-push-control.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-web-push-control");
const AGENT_ID = createAgentId("agent-web-push-control");
const T0 = "2026-10-26T12:00:00.000Z";

function message(kind: "command" | "query", type: string, payload: unknown, actorType = "owner") {
  return gatewayV2MessageSchema.parse({
    schemaVersion: "gateway.v2",
    kind,
    type,
    messageId: `message-${type}`,
    correlationId: `correlation-${type}`,
    causationId: null,
    dataClassification: "private",
    risk: "low",
    authorizationRef: kind === "command" ? "authorization-01" : null,
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
    actor: { actorType, actorId: "owner-subject" },
    ...(kind === "command" ? { idempotencyKey: `idempotency-${type}-${Math.random()}` } : {}),
    payload,
  });
}

describe("[WP-5] push kinds gateway control", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-web-push-control-"));
    directories.push(stateRoot);
    const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => T0,
    });
    closers.push(() => repository.close());
    return new ProductionWebPushControl({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      store: repository.webPush(),
      clock: { now: () => T0 },
    });
  }

  const status = async (control: ProductionWebPushControl) => {
    const snapshot = await control.query(
      message("query", "push.status.read", {}) as GatewayV2Query,
    );
    gatewayV2MessageSchema.parse(snapshot);
    if (snapshot.type !== "push.status.snapshot") throw new Error("unexpected snapshot");
    return snapshot.payload;
  };

  it("[WP-5] keeps one set of notification kinds for the account and lets only the owner change it", async () => {
    const control = await setup();
    expect(await status(control)).toEqual({
      kinds: ["reminder", "approval", "run"],
      generatedAt: T0,
    });
    await control.execute(
      message("command", "push.kind.set", { kind: "run", enabled: false }) as GatewayV2Command,
    );
    expect((await status(control)).kinds).toEqual(["reminder", "approval"]);
    await control.execute(
      message("command", "push.kind.set", { kind: "reminder", enabled: false }) as GatewayV2Command,
    );
    expect((await status(control)).kinds).toEqual(["approval"]);
    await expect(
      control.execute(
        message(
          "command",
          "push.kind.set",
          { kind: "run", enabled: true },
          "client",
        ) as GatewayV2Command,
      ),
    ).rejects.toThrow("WEB_PUSH_OWNER_REQUIRED");
    expect((await status(control)).kinds).toEqual(["approval"]);
  });

  it("[WP-5] REVERSE: the removed web push subscription commands no longer parse", () => {
    for (const type of [
      "push.subscription.set",
      "push.test",
      "presence.heartbeat",
      "push.feedback.record",
    ])
      expect(() => message("command", type, {})).toThrow();
  });
});
