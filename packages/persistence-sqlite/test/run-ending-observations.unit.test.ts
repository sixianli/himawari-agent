import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunEndingRecord } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { schemaCatalog } from "../src/schema-catalog.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function opened() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-run-endings-"));
  directories.push(stateRoot);
  const databasePath = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(databasePath);
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
  } finally {
    database.close();
  }
  const rows = () => {
    const reading = openQualifiedDatabase(databasePath);
    try {
      return reading
        .prepare(
          `SELECT ending, confidence, steps_succeeded AS succeeded, steps_failed AS failed,
                  waiting, went_on AS wentOn, would_go_on AS wouldGoOn, first_gap AS firstGap,
                  unchecked_reason AS uncheckedReason, recorded_at AS recordedAt
           FROM run_ending_observations`,
        )
        .all();
    } finally {
      reading.close();
    }
  };
  return { store: repository.runObservations(), rows };
}

const ending = (input: Partial<RunEndingRecord> = {}): RunEndingRecord => ({
  ownerId: "o" as never,
  agentId: "a" as never,
  runId: "run" as never,
  ending: "untried",
  confidence: 910,
  stepsSucceeded: 0,
  stepsFailed: 1,
  waiting: 0,
  wouldGoOn: true,
  wentOn: true,
  uncheckedReason: null,
  recordedAt: "2026-12-23T12:00:00.000Z",
  ...input,
});

describe("[ADR-0400] one row per run says how it stopped", () => {
  it("keeps the last ending, how often it went on, and what first held it back", async () => {
    const { store, rows } = await opened();
    await store.recordEnding(ending());
    await store.recordEnding(
      ending({ ending: "unproven", stepsSucceeded: 2, recordedAt: "2026-12-23T12:01:00.000Z" }),
    );
    await store.recordEnding(
      ending({
        ending: "done",
        confidence: 990,
        stepsSucceeded: 3,
        wouldGoOn: false,
        wentOn: false,
        recordedAt: "2026-12-23T12:02:00.000Z",
      }),
    );
    expect(rows()).toEqual([
      {
        ending: "done",
        confidence: 990,
        succeeded: 3,
        failed: 1,
        waiting: 0,
        wentOn: 2,
        wouldGoOn: 0,
        firstGap: "untried",
        uncheckedReason: null,
        recordedAt: "2026-12-23T12:02:00.000Z",
      },
    ]);
  });

  it("keeps why a run was not checked, and no gap for a run that never went on", async () => {
    const { store, rows } = await opened();
    await store.recordEnding(
      ending({
        ending: "unchecked",
        confidence: null,
        wentOn: false,
        uncheckedReason: "RUN_ENDING_HTTP_402",
      }),
    );
    expect(rows()).toMatchObject([
      { ending: "unchecked", wentOn: 0, firstGap: null, uncheckedReason: "RUN_ENDING_HTTP_402" },
    ]);
  });

  it.each([
    { ending: "finished" as never },
    { confidence: 1001 },
    { stepsFailed: -1 },
    { uncheckedReason: "why" },
    { ending: "unchecked" as const, uncheckedReason: null },
    { recordedAt: "yesterday" },
  ])("refuses a record that does not hold together: %j", async (wrong) => {
    const { store, rows } = await opened();
    await expect(store.recordEnding(ending(wrong))).rejects.toMatchObject({
      code: "PORT_INVALID_OPERATION",
    });
    expect(rows()).toEqual([]);
  });

  it("is in the catalog of stored data as numbers and names only", () => {
    expect(schemaCatalog.find(({ table }) => table === "run_ending_observations")).toMatchObject({
      encryption: "metadata_only",
    });
  });
});
