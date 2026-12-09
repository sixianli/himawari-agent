import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const skills = path.join(root, "apps/agent-service/src/skills");
const SELFTEST = "selftest.sh";
const RUNNABLE = /\.(py|sh|mjs|js)$/;
const COMMAND_BLOCK = /^```(bash|sh|shell)\s*$/m;

function skillsMissingSelftest(directory) {
  const missing = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const files = readdirSync(path.join(directory, entry.name));
    const instructions = readFileSync(path.join(directory, entry.name, "SKILL.md"), "utf8");
    const runsCommands =
      COMMAND_BLOCK.test(instructions) ||
      files.some((file) => file !== SELFTEST && RUNNABLE.test(file));
    if (runsCommands && !files.includes(SELFTEST)) missing.push(entry.name);
  }
  return missing.sort();
}

describe("[I-261204-ug4w] 技能用到的命令，电脑镜像里必须都有", () => {
  it("每个会运行命令的技能都带自检脚本", () => {
    expect(skillsMissingSelftest(skills)).toEqual([]);
    expect(readdirSync(path.join(skills, "documents"))).toContain(SELFTEST);
  });

  it("REVERSE: 去掉文档技能的自检脚本（事故时的样子），检查就点名它", () => {
    const copy = mkdtempSync(path.join(os.tmpdir(), "skill-selftests-"));
    try {
      cpSync(skills, copy, { recursive: true });
      rmSync(path.join(copy, "documents", SELFTEST));
      expect(skillsMissingSelftest(copy)).toEqual(["documents"]);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("CI 的电脑资格作业和上线装电脑时都在镜像里跑每个技能的自检", () => {
    const workflow = readFileSync(path.join(root, ".github/workflows/user-computer.yml"), "utf8");
    expect(workflow).toContain("- apps/agent-service/src/skills/**");
    expect(workflow).toMatch(
      /for selftest in apps\/agent-service\/src\/skills\/\*\/selftest\.sh[\s\S]*--runtime=runsc --network none[\s\S]*"\$HIMAWARI_COMPUTER_IMAGE_ID" sh \/opt\/himawari\/skill\/selftest\.sh/,
    );
    const installer = readFileSync(
      path.join(root, "scripts/operations/computers/install-computers.sh"),
      "utf8",
    );
    const loop = installer.indexOf(
      'for selftest in "$repo"/apps/agent-service/src/skills/*/selftest.sh; do',
    );
    expect(loop).toBeGreaterThan(installer.indexOf('digest="$("$docker_bin" image inspect'));
    expect(loop).toBeLessThan(installer.indexOf('if [[ "$mode" == prepare ]]; then'));
    expect(installer).toContain("refuse SKILL_SELFTEST_FAILED");
  });

  it("文档技能的 Python 依赖只锁一份，服务器和电脑镜像装的是同一份", () => {
    const dockerfile = readFileSync(
      path.join(root, "packages/runtime-sandbox/computer-image/Dockerfile"),
      "utf8",
    );
    expect(dockerfile).toContain("COPY document-python-requirements.txt");
    expect(dockerfile).toContain("--require-hashes");
    const hostSystem = readFileSync(
      path.join(root, "scripts/delivery-mode/host-system.py"),
      "utf8",
    );
    expect(hostSystem).toContain(
      "packages/runtime-sandbox/computer-image/document-python-requirements.txt",
    );
  });
});
