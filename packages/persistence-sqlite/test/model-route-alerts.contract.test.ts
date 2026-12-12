import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";

const OWNER = "owner-model-route-store";
const AGENT = "agent-model-route-store";
const NOW = "2026-12-12T00:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function store() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-model-route-store-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT, OWNER);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    databasePath,
    minimumFreeBytes: 0,
    now: () => NOW,
  });
  return { repository, databasePath };
}

describe("the record of the last model outage push", () => {
  it("keeps one row per agent, overwrites it, refuses malformed rows and goes with the owner", async () => {
    const { repository, databasePath } = await store();
    const alerts = repository.modelRouteAlerts();
    const scope = { ownerId: OWNER, agentId: AGENT };
    try {
      expect(await alerts.alert(scope)).toBeNull();
      expect(await alerts.read(scope)).toEqual({ lastSuccessAt: null, outage: null });
      await alerts.recordAlert({
        ...scope,
        state: "down",
        since: NOW,
        httpStatus: 403,
        notifiedAt: "2026-12-12T00:05:00.000Z",
      });
      await alerts.recordAlert({
        ...scope,
        state: "up",
        since: NOW,
        httpStatus: 403,
        notifiedAt: "2026-12-13T04:00:00.000Z",
      });
      expect(await alerts.alert(scope)).toEqual({
        state: "up",
        since: NOW,
        httpStatus: 403,
        notifiedAt: "2026-12-13T04:00:00.000Z",
      });
      await expect(
        alerts.recordAlert({
          ...scope,
          state: "down",
          since: "yesterday",
          httpStatus: 403,
          notifiedAt: NOW,
        }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
    } finally {
      await repository.close();
    }
    const database = openQualifiedDatabase(databasePath);
    try {
      const plan = database
        .prepare(
          `EXPLAIN QUERY PLAN SELECT settled_at FROM model_invocation_identities
            WHERE owner_id = ? AND agent_id = ? AND status = 'settled'
            ORDER BY settled_at DESC LIMIT 1`,
        )
        .all(OWNER, AGENT)
        .map((row) => (row as { detail: string }).detail)
        .join("\n");
      expect(plan).toContain("model_invocation_identities_settled");
      database.prepare("DELETE FROM agents WHERE id = ?").run(AGENT);
      expect(database.prepare("SELECT count(*) AS rows FROM model_route_alerts").get()).toEqual({
        rows: 0,
      });
    } finally {
      database.close();
    }
    expect(schemaCatalog.find(({ table }) => table === "model_route_alerts")).toMatchObject({
      productPort: "ModelRouteAlertPort",
      encryption: "metadata_only",
    });
  });
});
