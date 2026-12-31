import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyMigrations,
  createVerifiedMigrationSnapshot,
  loadBundledMigrations,
  openQualifiedDatabase,
} from "../src/index.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

const target = (type: string) => ({ intentSnapshot: { targets: [{ type, ref: "one" }] } });

describe("cards say who waits for the answer migration", () => {
  it("[I-261231-i3lo] marks the waiting cards a program answers, and leaves every other card alone", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-card-answer-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(
      ({ name }) => name === "cards_say_who_waits_for_the_answer",
    );
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    const cases: readonly [string, string, object, boolean][] = [
      ["soul", "pending", target("soul-proposal"), true],
      ["skill-trial", "pending", target("skill-trial"), true],
      [
        "file",
        "pending",
        { intentSnapshot: { capabilityRef: "workspace.file.apply", targets: [] } },
        true,
      ],
      ["hand-over", "pending", { display: { handOver: { reason: "付款" } } }, true],
      ["password", "pending", { display: { passwordAsk: { kind: "file" } } }, true],
      ["mac-away", "pending", { display: { macChrome: { state: "away" } } }, true],
      ["mac-here", "pending", { display: { macChrome: { state: "ready" } } }, false],
      ["mail", "pending", { ...target("recipient"), display: { displayTitle: "发信" } }, false],
      ["old-soul", "denied", target("soul-proposal"), false],
    ];
    database.pragma("foreign_keys = OFF");
    const columns = (
      database.prepare("PRAGMA table_info(approval_requests)").all() as {
        name: string;
        notnull: number;
        type: string;
      }[]
    ).filter(({ name, notnull }) => notnull === 1 || name === "id" || name === "record_json");
    const insert = database.prepare(
      `INSERT INTO approval_requests (${columns.map(({ name }) => name).join(", ")})
       VALUES (${columns.map(() => "?").join(", ")})`,
    );
    for (const [id, status, record] of cases)
      insert.run(
        ...columns.map(({ name, type }) => {
          if (name === "id") return id;
          if (name === "status") return status;
          if (name === "record_json") return JSON.stringify({ id, status, ...record });
          if (name === "risk") return "low";
          return type === "INTEGER" ? 1 : `${name}-${id}`;
        }),
      );
    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    const after = database
      .prepare("SELECT id, record_json AS json FROM approval_requests ORDER BY rowid")
      .all() as { id: string; json: string }[];
    expect(after.map(({ id, json }) => [id, JSON.parse(json)])).toEqual(
      cases.map(([id, status, record, marked]) => [
        id,
        { id, status, ...record, ...(marked ? { answerGoesTo: "program" } : {}) },
      ]),
    );
    database.close();
  }, 30_000);
});
