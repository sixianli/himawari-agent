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

describe("unopened owner letter migration", () => {
  it("[I-261223-bvaa] letters answered by a run that never opened them are told again, and no others", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-unopened-letter-"));
    directories.push(directory);
    const database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
    const migrations = await loadBundledMigrations();
    const sequence = migrations.findIndex(({ name }) => name === "owner_letters_really_read");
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
         external_content, from_owner, priority, status, outcome, run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, 3, 'done', ?, ?, ?, ?)`,
    );
    const call = database.prepare(
      `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool, outcome,
         occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const cases = [
      ["unopened", "owner", "own_mail_owner", "answered", "web_search", "succeeded", null],
      ["open-failed", "owner", "own_mail_owner", "answered", "mail_read", "failed", null],
      ["opened", "owner", "own_mail_owner", "answered", "mail_read", "succeeded", T0],
      ["waiting", "owner", "own_mail_owner", null, "web_search", "succeeded", T0],
      ["stranger", "other", "own_mail", "silent", "web_search", "succeeded", T0],
    ] as const;
    for (const [index, [id, sender, kind, outcome, tool, result]] of cases.entries()) {
      mail.run(id, OWNER, AGENT, ADDRESS, sender, id, `${index}`.repeat(64), id, T0, T0);
      event.run(`event-${id}`, OWNER, AGENT, kind, id, id, outcome, `run-${id}`, T0, T0);
      call.run(OWNER, AGENT, `run-${id}`, `call-${id}`, tool, result, T0);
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
        .map(([id, , , , , , toldAt]) => ({ id, toldAt }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    );
    database.close();
  }, 30_000);
});
