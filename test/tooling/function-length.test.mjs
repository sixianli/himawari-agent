import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { longFunctions } from "../../scripts/check-function-length.mjs";

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../scripts/check-function-length.mjs",
);
const folders = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const body = (lines) => "  step();\n".repeat(lines - 2);
const plain = (name, lines) => `export function ${name}() {\n${body(lines)}}\n`;

function repository(files) {
  const root = mkdtempSync(path.join(tmpdir(), "function-length-"));
  folders.push(root);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  const write = (written) => {
    for (const [file, text] of Object.entries(written)) {
      mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q");
  write({ "README.md": "x\n", ...files });
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const check = () =>
    spawnSync(process.execPath, [script, "--root", root], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_EVENT_PATH: "" },
    });
  return { root, write, check };
}

const FILE = "apps/one/src/one.ts";

describe("the check against a repository", () => {
  it("stops a new function of 201 lines and lets one of 200 through", () => {
    const { write, check } = repository({});
    write({ [FILE]: plain("start", 201) });
    const red = check();
    expect(red.stderr).toContain("FUNCTION_TOO_LONG apps/one/src/one.ts:1 start 有 201 行");
    expect(red.status).toBe(1);
    write({ [FILE]: plain("start", 200) });
    expect(check().status).toBe(0);
  });

  it("stops an old long function from growing by one line, and lets it stay or shrink", () => {
    const { write, check } = repository({ [FILE]: plain("start", 300) });
    write({ [FILE]: plain("start", 301) });
    const red = check();
    expect(red.stderr).toContain("FUNCTION_GREW apps/one/src/one.ts:1 start 从 300 行长到 301 行");
    expect(red.status).toBe(1);
    write({ [FILE]: `${plain("start", 300)}export const more = 1;\n` });
    expect(check().status).toBe(0);
    write({ [FILE]: plain("start", 250) });
    expect(check().status).toBe(0);
  });

  it("lets an old long function move to another file, but not grow on the way", () => {
    const { root, write, check } = repository({ [FILE]: plain("start", 300) });
    renameSync(path.join(root, FILE), path.join(root, "apps/one/src/two.ts"));
    expect(check().status).toBe(0);
    write({ "apps/one/src/two.ts": plain("start", 310) });
    expect(check().stderr).toContain("FUNCTION_GREW apps/one/src/two.ts:1 start 从 300 行长到 310");
  });

  it("does not excuse a new long function because another file still has one of that name", () => {
    const { write, check } = repository({ [FILE]: plain("start", 300) });
    write({
      [FILE]: `${plain("start", 300)}export const more = 1;\n`,
      "packages/two/src/two.ts": plain("start", 250),
    });
    expect(check().stderr).toContain("FUNCTION_TOO_LONG packages/two/src/two.ts:1 start");
  });

  it("leaves long functions alone in files the change does not touch, and in tests", () => {
    const { write, check } = repository({ [FILE]: plain("start", 300) });
    write({
      "apps/one/test/one.test.ts": plain("start", 300),
      "apps/one/src/two.ts": "export {};",
    });
    expect(check().status).toBe(0);
  });
});

describe("which functions are long", () => {
  const named = (text) =>
    longFunctions("one.ts", text, 3).map(({ name, lines }) => `${name} ${lines}`);

  it.each([
    ["a method", "class A {\n  go() {\n    a();\n    b();\n  }\n}", ["A.go 4"]],
    ["an arrow in a variable", "const go = () => {\n  a();\n  b();\n};", ["go 4"]],
    ["a field of an object", "const o = {\n  go: () => {\n    a();\n    b();\n  },\n};", ["go 4"]],
    [
      "a callback, under the function around it",
      "function go() {\n  on(() => {\n    a();\n    b();\n  });\n}",
      ["go 6"],
    ],
    [
      "a constructor",
      "class A {\n  constructor() {\n    a();\n    b();\n  }\n}",
      ["A.constructor 4"],
    ],
    ["a callback with no name around it", "on(() => {\n  a();\n  b();\n});", ["没有名字的函数 4"]],
    ["nothing when all are short", "function go() {\n  a();\n}", []],
  ])("finds %s", (_what, text, expected) => {
    expect(named(text)).toEqual(expected);
  });
});
