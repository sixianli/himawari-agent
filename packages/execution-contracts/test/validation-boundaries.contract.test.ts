import { describe, expect, it } from "vitest";
import {
  enumeration,
  integer,
  literal,
  machineString,
  object,
  timestamp,
} from "../src/validation.ts";

describe("strict wire value boundaries", () => {
  it.each([null, 0, "invalid", "2026-09-14", "2026-09-14T00:00:00+00:00"])(
    "requires canonical timestamp %j",
    (value) => {
      expect(() => timestamp.parse(value, "$.at")).toThrow("$.at");
    },
  );
  it.each([null, "", "a".repeat(129), "contains space", "line\nbreak"])(
    "rejects invalid identifier %j",
    (value) => {
      expect(() => machineString.parse(value)).toThrow();
    },
  );
  it.each([0, 11, 1.5, Number.NaN, Infinity, "2"])(
    "enforces inclusive integer bounds for %j",
    (value) => {
      expect(() => integer(1, 10).parse(value)).toThrow();
    },
  );
  it("preserves primitive types, bounds and nested error paths", () => {
    const schema = object({
      mode: literal("fixed"),
      count: integer(1, 10),
      state: enumeration(["ready", "waiting"]),
      ref: machineString,
      at: timestamp,
    });
    const value = {
      mode: "fixed",
      count: 10,
      state: "ready",
      ref: "one",
      at: "2026-09-14T00:00:00.000Z",
    };
    expect(schema.parse(structuredClone(value))).toEqual(value);
    expect(Object.isFrozen(schema.parse(value))).toBe(true);
    expect(() => schema.parse({ ...value, ref: false })).toThrow("$.ref");
    expect(() => schema.parse({ ...value, mode: "other" })).toThrow("$.mode");
    expect(() => schema.parse({ ...value, extra: true })).toThrow("$.extra");
    const { mode: _mode, ...missing } = value;
    expect(() => schema.parse(missing)).toThrow("$.mode");
    expect(() => schema.parse([])).toThrow("expected an object");
  });
});
