import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHAT_CONTENT_REGISTRY,
  type ChatContentHandling,
} from "../src/chat-deletion/chat-content-registry.ts";
import { chatContentRegistryProblems } from "../src/chat-deletion/registry-problems.ts";
import { openQualifiedDatabase, schemaCatalog } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

let directory: string;
let database: Database.Database;

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "himawari-chat-registry-"));
  await copyMigratedDatabase(path.join(directory, "product.sqlite"));
  database = openQualifiedDatabase(path.join(directory, "product.sqlite"));
});

afterAll(async () => {
  database.close();
  await rm(directory, { recursive: true });
});

describe("[ADR-0375] every table says what happens to it when a round is deleted", () => {
  it("covers exactly the tables the migrations create", () => {
    expect(chatContentRegistryProblems(database, CHAT_CONTENT_REGISTRY)).toEqual([]);
  });

  it("has the schema catalog say what every deletion record holds", () => {
    const records = Object.entries(CHAT_CONTENT_REGISTRY).flatMap(
      ([table, { handling, ...rest }]) =>
        handling === "kept" && "because" in rest && rest.because === "deletion-record"
          ? [table]
          : [],
    );
    const described = new Set(schemaCatalog.map(({ table }) => table));
    expect(records).toContain("chat_deletions");
    expect(records.filter((table) => !described.has(table))).toEqual([]);
  });

  it("keeps the spending of the shared cloud voice when a round is deleted, and the catalog says it holds no words", () => {
    expect(CHAT_CONTENT_REGISTRY["speech_months"]?.handling).toBe("kept");
    expect(schemaCatalog.find(({ table }) => table === "speech_months")).toMatchObject({
      encryption: "none",
    });
  });

  it("keeps the chosen look when a round is deleted, and the catalog says it holds no words", () => {
    expect(CHAT_CONTENT_REGISTRY["owner_looks"]?.handling).toBe("kept");
    expect(schemaCatalog.find(({ table }) => table === "owner_looks")).toMatchObject({
      encryption: "metadata_only",
    });
  });

  it("keeps every table about phone calls when the round that asked for the call is deleted", () => {
    const phone = database
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND name LIKE 'phone%'")
      .pluck()
      .all() as string[];
    expect(phone).toContain("phone_calls");
    expect(phone.filter((table) => CHAT_CONTENT_REGISTRY[table]?.handling !== "kept")).toEqual([]);
  });

  it("stops a new table that nobody registered", () => {
    database.exec("CREATE TABLE chat_notes (id TEXT PRIMARY KEY, body TEXT) STRICT");
    try {
      expect(chatContentRegistryProblems(database, CHAT_CONTENT_REGISTRY)).toEqual([
        "chat_notes: not registered",
      ]);
    } finally {
      database.exec("DROP TABLE chat_notes");
    }
  });

  it("stops an entry that calls a table with encrypted text plain numbers", () => {
    const wrong: Record<string, ChatContentHandling> = {
      ...CHAT_CONTENT_REGISTRY,
      missed_records: { handling: "kept", because: "ids-and-numbers" },
    };
    expect(chatContentRegistryProblems(database, wrong)).toEqual([
      "missed_records: record_ref points at encrypted text, so it cannot be kept as ids-and-numbers",
    ]);
  });

  it("stops a table that keeps rows of the main conversation pointing at deleted text", () => {
    const wrong: Record<string, ChatContentHandling> = {
      ...CHAT_CONTENT_REGISTRY,
      thread_command_receipts: {
        handling: "taken",
        found: [{ column: "thread_id", holds: "dispatched-thread" }],
      },
      reliable_events: {
        handling: "points",
        pointer: { column: "payload_ref", becomes: "null" },
      },
    };
    expect(chatContentRegistryProblems(database, wrong)).toEqual([
      "reliable_events: payload_ref cannot be left empty",
      "thread_command_receipts: result_ref points at encrypted text, and rows of the main conversation stay; name it as a pointer",
    ]);
  });

  it("stops an entry that looks for an owner a table does not name", () => {
    const wrong: Record<string, ChatContentHandling> = {
      ...CHAT_CONTENT_REGISTRY,
      project_planned_lines: { handling: "taken", found: [{ column: "run_id", holds: "run" }] },
    };
    expect(chatContentRegistryProblems(database, wrong)).toEqual([
      "project_planned_lines: run_id does not say whose row it is",
    ]);
  });

  it("stops a new column in a table whose rows stay but lose their words", () => {
    database.exec("ALTER TABLE inbox_events ADD COLUMN opening_words TEXT");
    try {
      expect(chatContentRegistryProblems(database, CHAT_CONTENT_REGISTRY)).toEqual([
        "inbox_events: opening_words is neither cleared nor listed as staying",
      ]);
    } finally {
      database.exec("ALTER TABLE inbox_events DROP COLUMN opening_words");
    }
  });

  it("stops an entry that relies on a cascade the schema does not have", () => {
    const wrong: Record<string, ChatContentHandling> = {
      ...CHAT_CONTENT_REGISTRY,
      missed_records: { handling: "follows", parent: "thread_messages" },
    };
    expect(chatContentRegistryProblems(database, wrong)).toEqual([
      "missed_records: does not cascade from thread_messages",
    ]);
  });
});
