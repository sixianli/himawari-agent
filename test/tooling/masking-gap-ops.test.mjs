import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/operations/production-ops.sh");

describe("production-ops masking-gap", () => {
  it("[I-261224-jhvy] masking-gap compares the rules at a commit on main as the service account, prints only its own count lines, and refuses any other commit", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "masking-gap-ops-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const publicKey = path.join(directory, "ops.pub.pem");
    writeFileSync(publicKey, "invented key\n");
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-24-cefd7cf100d6f");
    mkdirSync(
      path.join(release, "lib/himawari-agent/node_modules/@himawari-agent/sensitive-capture"),
      { recursive: true },
    );
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(unit, `[Service]\nExecStart=${release}/bin/himawari-service\n`);
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const mirror = path.join(directory, "gap-mirror");
    const stored = {
      "packages/sensitive-capture/src/index.ts": "export {};\n",
      "packages/application/src/services/model-egress.ts": "export {};\n",
      "scripts/operations/masking-gap.mjs": `import { existsSync } from "node:fs";
const [modules, sources] = process.argv.slice(2);
const read = existsSync(\`\${sources}/packages/sensitive-capture/src/index.ts\`);
console.log(\`OPS_MASKGAP_READ {"rules":\${read},"modules":\${modules.endsWith("/node_modules")}}\`);
console.log("主人说过的一句话");
console.error("主人说过的另一句话");
`,
    };
    for (const [file, text] of Object.entries(stored)) {
      mkdirSync(path.dirname(path.join(mirror, file)), { recursive: true });
      writeFileSync(path.join(mirror, file), text);
    }
    const git = (...args) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args], {
        encoding: "utf8",
      });
    git("init", "--quiet", "--initial-branch=main");
    git("add", ".");
    expect(git("commit", "--quiet", "-m", "main").status).toBe(0);
    const commit = git("rev-parse", "main").stdout.trim();
    const environment = {
      PATH: process.env.PATH,
      HIMAWARI_OPS_PUBLIC_KEY: publicKey,
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_MIRROR: mirror,
      HIMAWARI_OPS_NODE: process.execPath,
    };
    const compare = (at) =>
      spawnSync("bash", [script, "masking-gap"], {
        encoding: "utf8",
        env: environment,
        input: `${at}\n`,
      });
    const child = compare(commit);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(`OPS_MASKGAP_COMPARED rules_at=${commit}`);
    expect(child.stdout).toContain('OPS_MASKGAP_READ {"rules":true,"modules":true}');
    expect(child.stdout).not.toContain("主人");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      "runuser -u himawari-prod",
    );
    for (const at of ["", "main", "0".repeat(40)]) {
      const refused = compare(at);
      expect(refused.status).toBe(64);
      expect(refused.stderr).toContain("OPS_REFUSED MASKING_GAP_AT_INVALID");
    }
  });
});
