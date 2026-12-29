import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [checkout, base, output, python] = process.argv.slice(2);
if (!checkout || !base || !output || !python)
  throw new Error(
    "用法：check-rounds.mjs <代码目录> <原来那次提交> <放成绩的目录> <固定版本的 python>",
  );

const HARNESS = "test/fixtures/product-path-harness.ts";
const TEST = "test/integration/rounds-exam.test.ts";
const KEPT_FROM_BASE = [
  HARNESS,
  "test/fixtures/product-path-device-client.ts",
  "test/fixtures/product-path-configuration.ts",
  "test/fixtures/production-service-main-child.mjs",
  "test/integration/global-setup.ts",
];
const STREAMED_TEXT = `      if (reply.streamMs) {
        const pieces = 20;
        const size = Math.ceil(reply.text.length / pieces);
        const chunk = (delta: object, finish_reason: string | null, extra: object = {}) =>
          \`data: \${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason }], ...extra })}\\n\\n\`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(chunk({ role: "assistant", content: "" }, null));
        let sent = 0;
        const timer = setInterval(() => {
          if (response.destroyed) return clearInterval(timer);
          response.write(chunk({ content: reply.text.slice(sent * size, (sent + 1) * size) }, null));
          sent += 1;
          if (sent < pieces) return;
          clearInterval(timer);
          response.write(chunk({ provider_metadata }, "stop", { usage }));
          response.end("data: [DONE]\\n\\n");
        }, reply.streamMs / pieces);
        return;
      }
`;

const report = (result) => {
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "result.json"), `${JSON.stringify(result, null, 1)}\n`);
  console.log(`CHECKED ${result.passed}/${result.of} ${result.broken ?? ""}`);
  process.exitCode = result.broken ? 1 : 0;
};
const run = (name, command, args, env = {}) => {
  const done = spawnSync(command, args, {
    cwd: checkout,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, `${name}.log`), `${done.stdout}\n${done.stderr}`);
  if (done.status !== 0) throw new Error(`${name} 没过`);
  return done.stdout;
};
const once = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error("EXAM_HARNESS_CHANGED");
  return text.replace(from, () => to);
};

const build = path.join(checkout, ".ci-output/rounds-exam");
const of = readFileSync(path.join(here, "rounds-exam.ts.txt"), "utf8").match(
  /^ {2}check\(/gmu,
).length;
try {
  rmSync(build, { recursive: true, force: true });
  mkdirSync(build, { recursive: true });
  run("install", "npm", ["ci", "--no-audit", "--no-fund"]);
  run("rebuild", "npm", ["rebuild", "better-sqlite3"]);
  run(
    "context",
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {createContext} from "./scripts/ci/context.mjs"; import {writeFileSync} from "node:fs"; import {execFileSync} from "node:child_process"; const base = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(); writeFileSync(".ci-output/rounds-exam/context.json", JSON.stringify(createContext({base})));`,
    ],
    { GITHUB_ACTIONS: "" },
  );
  run(
    "build",
    process.execPath,
    [
      "scripts/ci/build.mjs",
      "--output",
      ".ci-output/rounds-exam/build",
      "--context",
      ".ci-output/rounds-exam/context.json",
    ],
    { HIMAWARI_CI_PYTHON: python, GITHUB_ACTIONS: "" },
  );
  for (const file of KEPT_FROM_BASE)
    writeFileSync(
      path.join(checkout, file),
      execFileSync("git", ["show", `${base}:${file}`], { cwd: checkout, maxBuffer: 1024 ** 3 }),
    );
  const harness = readFileSync(path.join(checkout, HARNESS), "utf8");
  const answered = "      const finish = () =>\n        sse(response, [";
  writeFileSync(
    path.join(checkout, HARNESS),
    once(
      once(
        harness,
        "readonly text: string; readonly delayMs?: number }",
        "readonly text: string; readonly delayMs?: number; readonly streamMs?: number }",
      ),
      answered,
      `${STREAMED_TEXT}${answered}`,
    ),
  );
  copyFileSync(path.join(here, "rounds-exam.ts.txt"), path.join(checkout, TEST));
  const archive = readdirSync(path.join(build, "build")).find((name) => name.endsWith(".tar.gz"));
  try {
    run(
      "exam",
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--config",
        "vitest.workspace.ts",
        "--project",
        "integration",
        TEST,
      ],
      {
        EXAM_OUT: output,
        HIMAWARI_CI_PYTHON: python,
        HIMAWARI_TEST_ARTIFACT: path.join(build, "build", archive),
        HIMAWARI_TEST_CONTEXT: path.join(build, "context.json"),
      },
    );
  } catch {}
  const checks = JSON.parse(readFileSync(path.join(output, "results.json"), "utf8"));
  report({
    of,
    passed: checks.filter(({ passed }) => passed).length,
    mustFailed: checks.filter(({ must, passed }) => must && !passed).map(({ name }) => name),
    notRun: of - checks.length,
    checks,
  });
} catch (error) {
  report({ of, passed: 0, broken: error.message, mustFailed: [], notRun: of, checks: [] });
} finally {
  rmSync(path.join(checkout, TEST), { force: true });
  execFileSync("git", ["checkout", "--", "test"], { cwd: checkout });
}
