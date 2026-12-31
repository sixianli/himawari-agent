import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepStatements } from "../src/sqlite-kept-statements.ts";

describe("statements kept between database operations", () => {
  let database: Database.Database;

  beforeEach(() => {
    database = new Database(":memory:");
    database.exec(
      "CREATE TABLE words (id INTEGER PRIMARY KEY, said TEXT); INSERT INTO words VALUES (1, 'a'), (2, 'b')",
    );
    keepStatements(database, 3);
  });

  afterEach(() => {
    database.close();
  });

  it("hands back the statement already parsed for the same text", () => {
    const sql = "SELECT said FROM words WHERE id = ?";
    expect(database.prepare(sql)).toBe(database.prepare(sql));
    expect(database.prepare(sql).pluck()).toBe(database.prepare(sql).pluck());
  });

  it("keeps the shape each caller asked for when two use the same text", () => {
    const sql = "SELECT id, said FROM words WHERE id = ?";
    const first = database.prepare(sql).pluck();
    const rows = database.prepare(sql);
    expect(first.get(1)).toBe(1);
    expect(rows.get(2)).toEqual({ id: 2, said: "b" });
    expect(first.get(2)).toBe(2);
    expect(first.pluck(false).get(1)).toEqual({ id: 1, said: "a" });
    expect(rows.raw().get(1)).toEqual([1, "a"]);
    expect(rows.get(1)).toEqual({ id: 1, said: "a" });
  });

  it("forgets the ones unused for longest", () => {
    const used = database.prepare("SELECT 1");
    const unused = database.prepare("SELECT 2");
    database.prepare("SELECT 3");
    expect(database.prepare("SELECT 1")).toBe(used);
    database.prepare("SELECT 4");
    expect(database.prepare("SELECT 1")).toBe(used);
    expect(database.prepare("SELECT 2")).not.toBe(unused);
    expect(unused.get()).toEqual({ 2: 2 });
  });

  it("follows a table that changed since the text was parsed", () => {
    const sql = "SELECT * FROM words WHERE id = 1";
    expect(database.prepare(sql).get()).toEqual({ id: 1, said: "a" });
    database.exec("ALTER TABLE words ADD COLUMN heard TEXT DEFAULT 'yes'");
    expect(database.prepare(sql).get()).toEqual({ id: 1, said: "a", heard: "yes" });
  });

  it("gives a second statement to a caller while the first is still being read", () => {
    const sql = "SELECT id FROM words ORDER BY id";
    const seen: unknown[] = [];
    for (const row of database.prepare(sql).iterate())
      seen.push([row, database.prepare(sql).all()]);
    expect(seen).toEqual([
      [{ id: 1 }, [{ id: 1 }, { id: 2 }]],
      [{ id: 2 }, [{ id: 1 }, { id: 2 }]],
    ]);
  });
});
