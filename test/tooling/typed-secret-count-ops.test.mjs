import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const script = path.join(root, "scripts/operations/production-ops.sh");

describe("production-ops typed-secret-count", () => {
  it("runs the rules on main as the service account and prints only its own count lines", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "typed-secret-count-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const publicKey = path.join(directory, "ops.pub.pem");
    writeFileSync(publicKey, "invented key\n");
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-25-c261b368c0000");
    mkdirSync(path.join(release, "lib/himawari-agent/node_modules/@himawari-agent/platform-node"), {
      recursive: true,
    });
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(unit, `[Service]\nExecStart=${release}/bin/himawari-service\n`);
    const runuser = path.join(directory, "runuser");
    const calls = path.join(directory, "calls");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(calls)}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const mirror = path.join(directory, "mirror");
    const stored = {
      "packages/sensitive-capture/src/typed-secret.ts": "export {};\n",
      "scripts/operations/masking-gap.mjs": "export {};\n",
      "scripts/operations/typed-secret-count.mjs": `import { existsSync } from "node:fs";
const [modules, sources] = process.argv.slice(2);
const read = existsSync(\`\${sources}/packages/sensitive-capture/src/typed-secret.ts\`);
console.log(\`OPS_TYPED_ALL {"rules":\${read},"modules":\${modules.endsWith("/node_modules")}}\`);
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
    const count = (installRoot) =>
      spawnSync("bash", [script, "typed-secret-count"], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HIMAWARI_OPS_PUBLIC_KEY: publicKey,
          HIMAWARI_OPS_INSTALL_ROOT: installRoot,
          HIMAWARI_OPS_UNIT_PATH: unit,
          HIMAWARI_OPS_RUNUSER: runuser,
          HIMAWARI_OPS_MIRROR: mirror,
          HIMAWARI_OPS_NODE: process.execPath,
        },
      });
    const child = count(install);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('OPS_TYPED_ALL {"rules":true,"modules":true}');
    expect(child.stdout).toContain("OPS_DONE ");
    expect(child.stdout).not.toContain("主人");
    expect(readFileSync(calls, "utf8")).toContain("runuser -u himawari-prod");
    const refused = count(path.join(directory, "elsewhere"));
    expect(refused.status).toBe(70);
    expect(refused.stderr).toContain("OPS_REFUSED TYPED_SECRET_RELEASE_UNKNOWN");
  });

  it("is offered by the workflow", () => {
    const workflow = readFileSync(path.join(root, ".github/workflows/production-ops.yml"), "utf8");
    expect(workflow).toContain("          - typed-secret-count\n");
  });
});
