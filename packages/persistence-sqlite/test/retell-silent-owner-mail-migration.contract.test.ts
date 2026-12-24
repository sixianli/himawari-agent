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
const T0 = "2026-12-23T14:16:39.000Z";
const OWNER = "owner-silent-mail";
const AGENT = "agent-silent-mail";
const ADDRESS = "himawari@mail.example";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("silent owner mail migration", () => {
  it("[I-261223-bvaa] letters the owner sent and never heard back about are told again, and no others", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-silent-mail-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "retell_silent_owner_mail");
    expect(sequence).toBeGreaterThan(0);
    applyMigrations(database, migrations.slice(0, sequence));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT, OWNER);
    database
      .prepare(
        "INSERT INTO own_mail_addresses (address, owner_id, agent_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(ADDRESS, OWNER, AGENT, T0);
    database.pragma("foreign_keys = OFF");
    const mail = database.prepare(
      `INSERT INTO own_mails (id, owner_id, agent_id, address, sender, conversation, identity,
         content_ref, bytes, received_at, told_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    );
    const event = database.prepare(
      `INSERT INTO inbox_events (id, owner_id, agent_id, source_kind, source_ref, source_version,
         external_content, from_owner, priority, status, outcome, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, 3, 'done', ?, ?, ?)`,
    );
    const cases = [
      ["silent", "owner", "own_mail_owner", "silent", null],
      ["told", "owner", "own_mail_owner", "told", T0],
      ["stranger", "other", "own_mail", "silent", T0],
    ] as const;
    for (const [index, [id, sender, kind, outcome]] of cases.entries()) {
      mail.run(id, OWNER, AGENT, ADDRESS, sender, id, `${index}`.repeat(64), id, T0, T0);
      event.run(`event-${id}`, OWNER, AGENT, kind, id, id, outcome, T0, T0);
    }

    database.pragma("foreign_keys = ON");
    const snapshot = await createVerifiedMigrationSnapshot(
      database,
      path.join(directory, "snapshot.sqlite"),
    );
    applyMigrations(database, migrations.slice(0, sequence + 1), { snapshot });

    expect(
      database.prepare("SELECT id, told_at AS toldAt FROM own_mails ORDER BY id").all(),
    ).toEqual(
      cases
        .map(([id, , , , toldAt]) => ({ id, toldAt }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
    database.close();
  }, 30_000);
});
