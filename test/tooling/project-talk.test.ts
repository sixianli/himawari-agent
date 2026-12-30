import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { nobodyIsTalking, readProjectTalk } from "../../scripts/evals/project-talk.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "project-talk-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("waits for the conversation and the coordinator, never for the code being written", async () => {
  const file = path.join(root, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = new Database(file);
  database.pragma("foreign_keys = OFF");
  database.pragma("ignore_check_constraints = ON");
  const insert = (table: string, row: Record<string, unknown>) => {
    const required = database.pragma(`table_info(${table})`) as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
    }[];
    const whole = {
      ...Object.fromEntries(
        required
          .filter(({ notnull, dflt_value }) => notnull === 1 && dflt_value === null)
          .map(({ name, type }) => [name, type === "INTEGER" ? 0 : `${name}:${row["id"]}`]),
      ),
      ...row,
    };
    database
      .prepare(
        `INSERT INTO ${table} (${Object.keys(whole).join(", ")}) VALUES (${Object.keys(whole)
          .map(() => "?")
          .join(", ")})`,
      )
      .run(...Object.values(whole));
  };
  insert("project_lines", { thread_id: "make", project_id: "p", owner_id: "o", agent_id: "a" });
  insert("runs", { id: "making", thread_id: "make", status: "running" });
  expect(nobodyIsTalking(file)).toBe(true);
  insert("runs", { id: "coordinating", thread_id: "coordinator", status: "running" });
  expect(nobodyIsTalking(file)).toBe(false);
  database.prepare("UPDATE runs SET status = 'completed' WHERE id = 'coordinating'").run();
  expect(nobodyIsTalking(file)).toBe(true);
  insert("inbox_events", { id: "e", thread_id: "coordinator", status: "pending" });
  expect(nobodyIsTalking(file)).toBe(false);
  insert("projects", { id: "later", created_at: "2026-12-30T02:00:00.000Z" });
  insert("projects", { id: "p", created_at: "2026-12-30T01:00:00.000Z" });
  insert("project_words", { id: "w", project_id: "p", message_id: "m" });
  insert("project_questions", { project_id: "p", subject: "钱" });
  expect(readProjectTalk(file)).toEqual({
    words: 1,
    wordsPerProject: [1, 0],
    questions: 1,
  });
  database.close();
});
