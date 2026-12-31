import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

function run({ knows = true, exit = 0 } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "last-request-"));
  directories.push(directory);
  const release = path.join(directory, "install/releases/2026-12-31-abcdef0");
  const dist = path.join(release, "lib/himawari/node_modules/@himawari-agent/agent-service/dist");
  mkdirSync(dist, { recursive: true });
  const heard = path.join(directory, "heard");
  if (knows) writeFileSync(path.join(dist, "ask-last-again.js"), "");
  writeFileSync(
    path.join(dist, "main.js"),
    `require("node:fs").writeFileSync(${JSON.stringify(heard)}, JSON.stringify(process.argv.slice(2)));
console.log('OPS_MODEL last_asked {"way":"whole","firstSaidMs":12}');
console.log("words that must not be printed");
console.error("words that must not be printed");
process.exit(${exit});
`,
  );
  const runuser = path.join(directory, "runuser");
  writeFileSync(runuser, '#!/bin/bash\nshift 3\nexec "$@"\n');
  chmodSync(runuser, 0o755);
  const publicKey = path.join(directory, "public.pem");
  writeFileSync(publicKey, "public\n");
  const unit = path.join(directory, "himawari.service");
  writeFileSync(unit, `[Service]\nExecStart=${release}/bin/x\n`);
  const config = path.join(directory, "config.json");
  const ran = spawnSync(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), "last-request-probe"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HIMAWARI_OPS_PUBLIC_KEY: publicKey,
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_CONFIG: config,
        HIMAWARI_OPS_STATE_ROOT: path.join(directory, "data"),
        HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "install"),
        HIMAWARI_OPS_UNIT_PATH: unit,
      },
    },
  );
  return {
    ...ran,
    config,
    secrets: path.join(directory, "data/state/secrets"),
    heard: existsSync(heard) ? JSON.parse(readFileSync(heard, "utf8")) : null,
  };
}

describe("[ADR-0428] 在生产机上把最近一次请求原样再问", () => {
  it("用正在跑的版本和配置问，只打印毫秒那几行", () => {
    const { status, stdout, stderr, heard, config, secrets } = run();
    expect(status, stderr).toBe(0);
    expect(heard).toEqual(["ask-last-again", "--config", config, "--secret-dir", secrets]);
    expect(stdout).toContain('OPS_MODEL last_asked {"way":"whole","firstSaidMs":12}');
    expect(stdout + stderr).not.toContain("must not be printed");
  });

  it("反向：有一问没答上，或者正在跑的版本还不会问，都算没成", () => {
    expect(run({ exit: 1 })).toMatchObject({
      status: 70,
      stderr: expect.stringContaining("OPS_REFUSED LAST_REQUEST_UNANSWERED"),
    });
    expect(run({ knows: false })).toMatchObject({
      status: 70,
      heard: null,
      stderr: expect.stringContaining("OPS_REFUSED RELEASE_LACKS_COMMAND"),
    });
  });

  it("工作流里能选它", () => {
    const workflow = parse(
      readFileSync(path.join(repository, ".github/workflows/production-ops.yml"), "utf8"),
    );
    expect(workflow.on.workflow_dispatch.inputs.action.options).toContain("last-request-probe");
  });
});
