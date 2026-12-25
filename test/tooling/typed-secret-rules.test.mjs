import { readFileSync } from "node:fs";
import * as rules from "@himawari-agent/sensitive-capture";
import { describe, expect, it } from "vitest";
import {
  forApple,
  RULES_PATH,
  render,
} from "../../clients/apple/scripts/make-typed-secret-rules.mjs";

const CHAT_WORDS = "clients/apple/Sources/HimawariChat/Resources";
const EXAM = "clients/apple/Tests/HimawariCoreTests/Fixtures/typed-secrets.json";

function standing(language) {
  const words = readFileSync(`${CHAT_WORDS}/${language}.lproj/Localizable.strings`, "utf8");
  return /^"secret\.standing" = "(.+)";$/mu.exec(words)?.[1];
}

describe("the password rules the Apple apps use", () => {
  it("are the ones the server has; run clients/apple/scripts/make-typed-secret-rules.mjs after a change", () => {
    expect(readFileSync(RULES_PATH, "utf8")).toBe(render(rules));
  });

  it("[reverse] a changed rule no longer matches the kept file", () => {
    const changed = {
      ...rules,
      TYPED_SECRET_PATTERNS: { ...rules.TYPED_SECRET_PATTERNS, passwordWord: "nothing" },
    };
    expect(readFileSync(RULES_PATH, "utf8")).not.toBe(render(changed));
  });

  it("keeps digits to 0-9 and the end to the very end, as the server reads them", () => {
    expect(forApple("^\\d{4}[T.\\d:\\]]\\d$")).toBe("^[0-9]{4}[T.0-9:\\]][0-9]\\z");
  });

  it("examines the very words the app leaves in place of a password", () => {
    expect(["zh-Hans", "ja", "en"].map(standing)).toEqual(
      JSON.parse(readFileSync(EXAM, "utf8")).stands,
    );
  });
});
