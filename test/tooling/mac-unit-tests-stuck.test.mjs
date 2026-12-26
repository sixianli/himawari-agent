import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const scheme = readFileSync(
  path.join(
    root,
    "clients/apple/App/Himawari.xcodeproj/xcshareddata/xcschemes/HimawariMac.xcscheme",
  ),
  "utf8",
);
const bundles = [
  ...new Set(
    [
      ...scheme
        .match(/<Testables>[\s\S]*<\/Testables>/u)[0]
        .matchAll(/BlueprintName = "([^"]*)"/gu),
    ].map((match) => match[1]),
  ),
];
let folder;

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function run(testing) {
  folder = mkdtempSync(path.join(tmpdir(), "mac-unit-tests-"));
  const bin = path.join(folder, "bin");
  const products = path.join(folder, "derived/Build/Products");
  mkdirSync(bin, { recursive: true });
  mkdirSync(products, { recursive: true });
  for (const name of bundles) mkdirSync(path.join(products, `${name}.xctest`));
  writeFileSync(
    path.join(products, "mac.xctestrun"),
    bundles.map((name) => `${name}.xctest`).join("\n"),
  );
  const commands = {
    xcodebuild: `[ "$1" = test-without-building ] || exit 0\n${testing}`,
    node: "exit 0",
    pgrep: '[ "$1" = -P ] && exec /usr/bin/pgrep "$@"\necho 4242',
    pkill: "exit 0",
    sample:
      'printf "Call graph:\\n    the main thread is waiting here\\n\\nTotal number in stack\\n"',
  };
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  return spawnSync(
    "bash",
    [
      path.join(root, "clients/apple/scripts/mac-app-and-unit-tests.sh"),
      root,
      path.join(folder, "derived"),
    ],
    {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HIMAWARI_UNIT_TEST_LIMIT_SECONDS: "1",
      },
    },
  );
}

it("stops Mac unit tests that hang and says where the test process is standing", () => {
  const result = run("exec sleep 60");
  expect(result.status).not.toBe(0);
  expect(result.status).not.toBeNull();
  expect(result.stderr).toContain("UNIT_TESTS_STUCK after 1s");
  expect(result.stderr).toContain("the main thread is waiting here");
});

it("leaves Mac unit tests that finish in time alone", () => {
  const passed = bundles.map(
    () => 'echo "Test run with 2 tests in 1 suite passed after 0.1 seconds."',
  );
  const result = run(passed.join("\n"));
  expect(result.stderr).not.toContain("UNIT_TESTS_STUCK");
  expect(result.stdout).toContain("UNIT_TESTS_PASSED");
  expect(result.status).toBe(0);
});
