import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CATALOG_PATH,
  camel,
  linesOnlyIn,
  linesOutOfOrder,
  readEnumeration,
  readFactories,
  readIdentifiers,
} from "../../clients/apple/scripts/make-health-catalog.mjs";

const CATALOG = readFileSync(CATALOG_PATH, "utf8");
const LANGUAGES = ["zh-Hans", "en", "ja"];
const NAMED_BY_THE_APP = {
  value: ["present", "unspecified"],
  workout: ["other"],
  mood: ["neutral"],
  unit: ["count", "steps", "floors", "count/min", "kcal", "%", "kg", "ms"],
};

function names(language) {
  const file = `clients/apple/Sources/HimawariSenses/Resources/${language}.lproj/Health.strings`;
  return new Map(
    [...readFileSync(file, "utf8").matchAll(/^"([^"]+)" = "(.*)";$/gmu)].map((m) => [m[1], m[2]]),
  );
}

function section(start) {
  const from = CATALOG.indexOf(start);
  expect(from, `${CATALOG_PATH} has no ${start}`).toBeGreaterThan(-1);
  const text = CATALOG.slice(from);
  return text.slice(0, text.search(/\n {4}\]/u));
}

function catalogKinds() {
  const typed = [...section("typed").matchAll(/HealthKind\("([^"]+)".*?shape: \.(\w+)/gu)].flatMap(
    (m) => (m[2] === "characteristic" ? [] : [m[1]]),
  );
  const special = [
    ...CATALOG.slice(CATALOG.indexOf("enum HealthSpecialKind")).matchAll(/^\s+case (\w+)$/gmu),
  ].flatMap((m) => (m[1] === "activitySummary" ? [] : [m[1]]));
  return [...typed, ...special];
}

function values(start) {
  return [...section(start).matchAll(/-?\d+: "([^"]+)"/gu)].map((m) => m[1]);
}

function shownCategoryValues() {
  const figures = readFileSync("clients/apple/Sources/HimawariCore/HealthFigures.swift", "utf8");
  const quiet = [
    .../nothingHappened: Set<String> = \[([^\]]+)\]/u.exec(figures)[1].matchAll(/"([^"]+)"/gu),
  ].map((m) => m[1]);
  const from = CATALOG.indexOf("static let categoryValues");
  const sets = CATALOG.slice(from, CATALOG.indexOf("static let workouts"));
  return [...sets.matchAll(/"(HK\w+)": \[([^\]]*)\]/gu)]
    .filter(([, set]) => set !== "HKCategoryValueSleepAnalysis")
    .map(([, , rows]) =>
      [...rows.matchAll(/: "([^"]+)"/gu)].map((m) => m[1]).filter((name) => !quiet.includes(name)),
    )
    .filter((shown) => shown.length > 1)
    .flat();
}

describe("the list of health kinds", () => {
  it("names every kind, workout, mood and value the phone can show in all three languages", () => {
    const kinds = catalogKinds();
    expect(kinds.length).toBeGreaterThan(150);
    const wanted = [
      ...kinds.map((kind) => `kind.${kind}`),
      ...shownCategoryValues().map((name) => `value.${name}`),
      ...values("workouts").map((name) => `workout.${name}`),
      ...values("moodValences").map((name) => `mood.${name}`),
      ...Object.entries(NAMED_BY_THE_APP).flatMap(([group, list]) =>
        list.map((name) => `${group}.${name}`),
      ),
    ];
    for (const language of LANGUAGES) {
      const known = names(language);
      expect(
        wanted.filter((key) => !known.get(key)),
        language,
      ).toEqual([]);
    }
  });

  it("uses the same keys and one place for the number in every language", () => {
    const [first, ...others] = LANGUAGES.map(names);
    for (const other of others) expect([...other.keys()].sort()).toEqual([...first.keys()].sort());
    for (const table of [first, ...others]) {
      for (const [key, value] of table) {
        if (key.startsWith("unit.")) expect(value.match(/%@/gu), key).toHaveLength(1);
      }
    }
  });

  it("[reverse] a kind Apple adds shows up as soon as it is in the header, a retired one does not", () => {
    const header = [
      "HK_EXTERN HKQuantityTypeIdentifier const HKQuantityTypeIdentifierStepCount API_AVAILABLE(ios(8.0));",
      "HK_EXTERN HKQuantityTypeIdentifier const HKQuantityTypeIdentifierMoonWalks API_AVAILABLE(ios(27.0));",
      'HK_EXTERN HKQuantityTypeIdentifier const HKQuantityTypeIdentifierOldOne API_DEPRECATED("gone", ios(8.0, 9.0));',
    ].join("\n");
    const found = JSON.stringify(readIdentifiers(header));
    expect(found).toContain("MoonWalks");
    expect(found).not.toContain("OldOne");
    expect(camel("HeartRate")).toBe("heartRate");
    expect(readFactories("")).toEqual([]);
  });

  it("asks for a renamed kind by the name the system still knows, and leaves other kinds alone", () => {
    const header = [
      "HK_EXTERN HKCategoryTypeIdentifier const HKCategoryTypeIdentifierStreetNoise API_AVAILABLE(ios(14.0)); // HKCategoryValueNoise",
      "HK_EXTERN HKCategoryTypeIdentifier const HKCategoryTypeIdentifierEarphoneNoise API_AVAILABLE(ios(14.2)); // HKCategoryValueNoise",
      'HK_EXTERN HKCategoryTypeIdentifier const HKCategoryTypeIdentifierNoise API_DEPRECATED_WITH_REPLACEMENT("HKCategoryTypeIdentifierStreetNoise", ios(13.0, 14.0));',
    ].join("\n");
    expect(readIdentifiers(header).map(({ id, identifier }) => [id, identifier])).toEqual([
      ["streetNoise", "HKCategoryTypeIdentifierNoise"],
      ["earphoneNoise", "HKCategoryTypeIdentifierEarphoneNoise"],
    ]);
  });

  it("says after which line a new kind belongs, because the kept list is in Apple's order", () => {
    const kept = ["steps", "sleep", "mood"].join("\n");
    const made = ["steps", "naps", "dreams", "sleep", "mood"].join("\n");
    expect(linesOnlyIn(made, kept)).toEqual(["（接在 steps 后面）", "naps", "dreams"]);
    expect(linesOnlyIn(kept, made)).toEqual([]);
  });

  it("says which kind is in the wrong place when nothing is missing", () => {
    const list = (...ids) => ids.map((id) => `        HealthKind("${id}"),`).join("\n");
    const moved = linesOutOfOrder(list("steps", "naps", "dreams"), list("naps", "steps", "dreams"));
    expect(moved[0]).toBe('HealthKind("steps"),（该接在 最前面 后面）');
    expect(moved).toContain('HealthKind("naps"),（该接在 HealthKind("steps"), 后面）');
    expect(linesOutOfOrder(list("steps", "naps"), list("steps", "naps"))).toEqual([]);
  });

  it("finds a list of values whichever way Apple declares it and wherever it is", () => {
    const body = "{\n    HKDanceStyleTango = 1,\n    HKDanceStyleWaltz,\n};";
    expect(
      readEnumeration(`typedef NS_ENUM(NSUInteger, HKDanceStyle) ${body}`, "HKDanceStyle"),
    ).toEqual([
      [1, "tango"],
      [2, "waltz"],
    ]);
    expect(() => readEnumeration("typedef NS_ENUM(NSInteger, HKOther) {", "HKDanceStyle")).toThrow(
      "HKDanceStyle",
    );
  });
});
