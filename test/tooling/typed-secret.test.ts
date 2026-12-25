import { readFileSync } from "node:fs";
import path from "node:path";
import { typedSecret } from "@himawari-agent/sensitive-capture";
import { describe, expect, it } from "vitest";

interface ExamCase {
  readonly say: string;
  readonly text: string;
  readonly cardWaiting?: boolean;
  readonly where?: "whole" | "inside";
  readonly value?: string;
}

const EXAM = "clients/apple/Tests/HimawariCoreTests/Fixtures/typed-secrets.json";
const { stands, cases } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../..", EXAM), "utf8"),
) as {
  readonly stands: readonly string[];
  readonly cases: readonly ExamCase[];
};

describe("typedSecret", () => {
  it.each(cases)("$say", ({ text, cardWaiting = false, where, value }) => {
    expect(typedSecret(text, { cardWaiting })).toEqual(
      where === undefined ? undefined : { where, value },
    );
  });

  it("stops asking about a password once its place holder stands in the sentence", () => {
    for (const { text, where, value } of cases) {
      if (where !== "inside" || value === undefined) continue;
      for (const stand of stands)
        expect(typedSecret(text.replaceAll(value, stand))?.value).not.toBe(value);
    }
  });

  it("finds the second password after the first one has been taken out", () => {
    for (const stand of stands)
      expect(typedSecret(`旧密码是${stand}，新密码是Green8Lake`)).toEqual({
        where: "inside",
        value: "Green8Lake",
      });
  });
});
