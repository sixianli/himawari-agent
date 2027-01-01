import { describe, expect, it } from "vitest";
import { joinSqliteOperations } from "../src/sqlite-operation-table.ts";
import { callByName } from "./support/call-by-name.ts";

const notes = { "note.double": (payload: { readonly value: number }) => payload.value * 2 };
const tags = { "tag.count": () => 3 };

describe("SQLite operations reached by name", () => {
  it("runs the operation that carries the name", () => {
    const { execute } = callByName({ operations: joinSqliteOperations(notes, tags) });
    expect(execute("note.double", { value: 21 })).toBe(42);
    expect(execute("tag.count", {})).toBe(3);
  });

  it.each(["note.triple", "toString", "constructor", "__proto__"])(
    "refuses %s, which no table carries",
    (operation) => {
      const { execute } = callByName({ operations: joinSqliteOperations(notes, tags) });
      expect(() => execute(operation, {})).toThrow(
        expect.objectContaining({ code: "PORT_INVALID_OPERATION" }),
      );
    },
  );

  it("does not let two tables carry the same name", () => {
    expect(() => joinSqliteOperations(notes, tags, { "tag.count": () => 4 })).toThrow(
      "SQLITE_OPERATION_NAMED_TWICE tag.count",
    );
  });

  it("gives each name its own payload and result types", () => {
    const joined = joinSqliteOperations(notes, tags);
    const doubled: number = joined["note.double"]({ value: 1 });
    expect(doubled).toBe(2);
    // @ts-expect-error
    expect(joined["note.double"]({ value: "1" })).toBe(2);
    // @ts-expect-error
    expect(joined["note.missing"]).toBeUndefined();
  });
});
