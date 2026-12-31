import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkBeforeMerge,
  checkMap,
  checkRepository,
  ciTestRuns,
  demoScenes,
  runByCi,
  schemeRunsUiTests,
  uiTestMethods,
} from "../../clients/apple/scripts/check-ui-test-map.mjs";

const fixtures = path.join(import.meta.dirname, "../fixtures/apple-ui-test-map");
const scenesAt = (name) => demoScenes(readFileSync(path.join(fixtures, `${name}.swift`), "utf8"));

const scrollTest = "HimawariUITests/DevicePageTests/testTheListScrollsToItsLastRow";
const uiTests = uiTestMethods([
  {
    source: `final class DevicePageTests: XCTestCase {\n    func testTheListScrollsToItsLastRow() {}\n}\nfinal class AccessibilityAuditTests: XCTestCase {\n    func testEveryDemoScene() throws {}\n}\n`,
  },
]);
const runs = ciTestRuns({
  workflows: [
    {
      file: "apple.yml",
      source: `jobs:\n  ui:\n    steps:\n      - run: >-\n          xcodebuild test-without-building\n          -only-testing:HimawariUITests\n          | tee log\n`,
    },
  ],
  readScript: () => undefined,
});
const audit = {
  test: "HimawariUITests/AccessibilityAuditTests/testEveryDemoScene",
  reason: "opens each scene once and audits it; it does not operate the page",
};

function mapOf(scenes, tested = new Map()) {
  return {
    notFunctionalTests: [audit],
    features: scenes.map((scene) =>
      tested.has(scene)
        ? { feature: scene, scenes: [scene], tests: [tested.get(scene)] }
        : { feature: scene, scenes: [scene], uncovered: "no UI test yet" },
    ),
  };
}

describe("iPhone feature to UI test map", () => {
  it("passes on this repository", () => {
    expect(checkRepository({ base: "HEAD" })).toEqual([]);
  });

  describe("the build 145 devices page that would not scroll", () => {
    const before = scenesAt("before-devices-page");
    const after = scenesAt("with-devices-page");
    const base = mapOf(before);

    it("is a scene b558851ad added", () => {
      expect(before).not.toContain("next-3-her-devices");
      expect(after).toContain("next-3-her-devices");
    });

    it("fails when the scene is added without touching the map", () => {
      const errors = checkMap({ map: base, scenes: after, tests: uiTests, runs, baseMap: base });
      expect(errors).toContain(
        "UI_MAP_SCENE_MISSING next-3-her-devices: add it to clients/apple/ui-test-map.json with the UI test that operates it",
      );
    });

    it("fails when the scene is added to the map as having no test", () => {
      const errors = checkMap({
        map: mapOf(after),
        scenes: after,
        tests: uiTests,
        runs,
        baseMap: base,
      });
      expect(errors.filter((error) => error.startsWith("UI_MAP_UNCOVERED_GREW"))).toEqual([
        expect.stringMatching(/^UI_MAP_UNCOVERED_GREW next-3-her\b/u),
        expect.stringMatching(/^UI_MAP_UNCOVERED_GREW next-3-her-privacy\b/u),
        expect.stringMatching(/^UI_MAP_UNCOVERED_GREW next-3-her-devices\b/u),
      ]);
    });

    it("fails when the only test named is the accessibility audit", () => {
      const tested = new Map(
        ["next-3-her", "next-3-her-privacy", "next-3-her-devices"].map((scene) => [
          scene,
          audit.test,
        ]),
      );
      const errors = checkMap({
        map: mapOf(after, tested),
        scenes: after,
        tests: uiTests,
        runs,
        baseMap: base,
      });
      expect(errors).toContain(
        `UI_MAP_TEST_NOT_FUNCTIONAL next-3-her-devices: ${audit.test} (${audit.reason})`,
      );
    });

    it("passes once each new scene names a UI test that CI runs", () => {
      const tested = new Map(
        ["next-3-her", "next-3-her-privacy", "next-3-her-devices"].map((scene) => [
          scene,
          scrollTest,
        ]),
      );
      expect(
        checkMap({ map: mapOf(after, tested), scenes: after, tests: uiTests, runs, baseMap: base }),
      ).toEqual([]);
    });
  });

  it("rejects a named test that does not exist or that no CI job runs", () => {
    const scenes = ["a"];
    const map = mapOf(scenes, new Map([["a", scrollTest]]));
    expect(checkMap({ map, scenes, tests: new Set(), runs, baseMap: map })).toEqual([
      `UI_MAP_TEST_MISSING a: ${scrollTest}`,
    ]);
    const onlyAudit = ciTestRuns({
      workflows: [
        {
          file: "apple.yml",
          source: `jobs:\n  ui:\n    steps:\n      - run: xcodebuild test -only-testing:HimawariUITests/AccessibilityAuditTests -skip-testing:HimawariUITests/DevicePageTests\n`,
        },
      ],
      readScript: () => undefined,
    });
    expect(checkMap({ map, scenes, tests: uiTests, runs: onlyAudit, baseMap: map })).toEqual([
      `UI_MAP_TEST_NOT_RUN_BY_CI a: ${scrollTest}`,
    ]);
  });

  it("reads the tests a workflow runs through a script, including a variable with a default", () => {
    const script = `only="\${HIMAWARI_E2E_ONLY:-HimawariUITests/EndToEndTests}"\nxcodebuild test-without-building \\\n  -only-testing:"$only" \\\n  -resultBundlePath x\n`;
    const found = ciTestRuns({
      workflows: [
        {
          file: "apple.yml",
          source: `jobs:\n  e2e:\n    steps:\n      - run: clients/apple/scripts/e2e.sh\n`,
        },
      ],
      readScript: (file) => (file === "clients/apple/scripts/e2e.sh" ? script : undefined),
    });
    expect(runByCi("HimawariUITests/EndToEndTests/testSending", found)).toBe(true);
    expect(runByCi(scrollTest, found)).toBe(false);
  });

  it("counts the whole suite only where a workflow runs it on merged main, not the few tests a pull request runs", () => {
    const suite = (trigger, extra = "") => [
      {
        file: "suite.yml",
        source: `on:\n  ${trigger}\njobs:\n  parts:\n    steps:\n      - run: node scripts/ci/iphone-suite.mjs --units "$UNITS"${extra}\n`,
      },
    ];
    const found = (workflows) =>
      ciTestRuns({ workflows, readScript: () => undefined, wholeSuite: [scrollTest] });
    expect(runByCi(scrollTest, found(suite("push: { branches: [main] }")))).toBe(true);
    expect(runByCi(audit.test, found(suite("push: { branches: [main] }")))).toBe(false);
    expect(runByCi(scrollTest, found(suite("pull_request: {}")))).toBe(false);
    expect(
      runByCi(
        scrollTest,
        found(suite("push: { branches: [main] }", ' --pull-request-until "$TESTS_UNTIL"')),
      ),
    ).toBe(false);
  });

  it("does not take a run of the Mac scheme's unit tests for a run of the iPhone UI tests", () => {
    const testable = (target) =>
      `<TestableReference\n skipped = "NO">\n<BuildableReference\n BlueprintName = "${target}">\n</BuildableReference>\n</TestableReference>`;
    expect(schemeRunsUiTests(testable("HimawariUITests"))).toBe(true);
    expect(schemeRunsUiTests(testable("HimawariCoreTests"))).toBe(false);
    const found = (scheme) =>
      ciTestRuns({
        workflows: [
          {
            file: "apple.yml",
            source:
              "jobs:\n  mac:\n    steps:\n      - run: xcodebuild test -scheme HimawariMac -quiet\n",
          },
        ],
        readScript: () => undefined,
        readScheme: () => scheme,
      });
    expect(runByCi(scrollTest, found(testable("HimawariCoreTests")))).toBe(false);
    expect(runByCi(scrollTest, found(testable("HimawariUITests")))).toBe(true);
  });

  it("ignores builds that do not run tests and selectors it cannot resolve", () => {
    const found = ciTestRuns({
      workflows: [
        {
          file: "apple.yml",
          source: `jobs:\n  b:\n    steps:\n      - run: xcodebuild build-for-testing -scheme Himawari\n      - run: xcodebuild test -only-testing:"$UNKNOWN"\n`,
        },
      ],
      readScript: () => undefined,
    });
    expect(found).toEqual([]);
  });

  it("reports scenes that left the app and scenes listed twice", () => {
    const map = {
      notFunctionalTests: [],
      features: [
        { feature: "one", scenes: ["a", "gone"], uncovered: "none yet" },
        { feature: "two", scenes: ["a"], uncovered: "none yet" },
      ],
    };
    expect(checkMap({ map, scenes: ["a"], tests: uiTests, runs, baseMap: map })).toEqual([
      "UI_MAP_SCENE_TWICE a: one and two",
      "UI_MAP_SCENE_GONE gone: it is no longer a demo scene",
    ]);
  });

  it("keeps the tests that must run before a merge pointing at real files and real tests", () => {
    const guard = { why: "came back", changed: ["A.swift"], tests: [scrollTest] };
    const check = (beforeMerge, files = ["A.swift"]) =>
      checkBeforeMerge({ map: { beforeMerge }, tests: uiTests, files });
    expect(check([guard])).toEqual([]);
    expect(check([guard], ["Moved.swift"])).toEqual(["UI_MAP_BEFORE_MERGE_FILE_GONE A.swift"]);
    expect(check([{ ...guard, tests: ["HimawariUITests/A/testGone"] }])).toEqual([
      "UI_MAP_BEFORE_MERGE_TEST_MISSING HimawariUITests/A/testGone",
    ]);
    expect(check([{ why: "", changed: ["A.swift"], tests: [] }])).toEqual([
      "UI_MAP_BEFORE_MERGE_WITHOUT_REASON",
      "UI_MAP_BEFORE_MERGE_EMPTY tests: ",
    ]);
  });
});
