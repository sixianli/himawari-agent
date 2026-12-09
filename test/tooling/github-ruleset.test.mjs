import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repositoryRoot, "scripts/delivery-mode/github-ruleset.sh");
const ci = parse(readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8"));
const requiredJobName = Object.values(ci.jobs).find((job) => job.name === "ci/required").name;
const queueAppId = 6039887;

const fakeGh = `#!/bin/sh
log="$FAKE_GH_DIR/calls"
n=$(ls "$FAKE_GH_DIR" | grep -c '^body-' || true)
method=GET
endpoint=""
input=""
while [ $# -gt 0 ]; do
  case "$1" in
    api) ;;
    --method) method="$2"; shift ;;
    --input) input="$2"; shift ;;
    --jq) shift ;;
    *) endpoint="$1" ;;
  esac
  shift
done
echo "$method $endpoint" >> "$log"
if [ "$input" = "-" ]; then cat > "$FAKE_GH_DIR/body-$n"; fi
case "$method $endpoint" in
  "GET apps/"*) echo ${queueAppId} ;;
  "GET repos/sixianli/himawari-agent/rulesets") cat "$FAKE_GH_DIR/existing" 2>/dev/null || true ;;
  *) echo ok ;;
esac
`;

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(mode, existing) {
  const dir = mkdtempSync(path.join(tmpdir(), "ruleset-test-"));
  dirs.push(dir);
  writeFileSync(path.join(dir, "gh"), fakeGh);
  chmodSync(path.join(dir, "gh"), 0o755);
  if (existing) writeFileSync(path.join(dir, "existing"), `${existing}\n`);
  execFileSync("sh", [script, mode], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_GH_DIR: dir },
  });
  const calls = readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n");
  const bodies = calls
    .map((_, index) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, `body-${index}`), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return { calls, bodies };
}

describe("规则集：不经合并队列合进 main 的 PR，分支必须包含最新的 main", () => {
  for (const mode of ["fast", "full"]) {
    it(`${mode} 模式新建这条规则集：只认 ci/required、要求分支最新、只有队列的 App 能跳过`, () => {
      const { calls, bodies } = run(mode, "");
      expect(calls).toContain("POST repos/sixianli/himawari-agent/rulesets");
      const upToDate = bodies.find((body) => body.name);
      expect(upToDate.conditions.ref_name.include).toEqual(["refs/heads/main"]);
      expect(upToDate.bypass_actors).toEqual([
        { actor_id: queueAppId, actor_type: "Integration", bypass_mode: "always" },
      ]);
      expect(upToDate.rules).toEqual([
        {
          type: "required_status_checks",
          parameters: {
            strict_required_status_checks_policy: true,
            do_not_enforce_on_create: false,
            required_status_checks: [{ context: requiredJobName, integration_id: 15368 }],
          },
        },
      ]);
    });
  }

  it("已经有这条规则集时就地更新，不重复新建", () => {
    const { calls } = run("fast", "4242");
    expect(calls).toContain("PUT repos/sixianli/himawari-agent/rulesets/4242");
    expect(calls).not.toContain("POST repos/sixianli/himawari-agent/rulesets");
  });

  it("主规则集不设可跳过的人，评测保护等必过项对队列的 App 照样生效", () => {
    const { bodies } = run("fast", "");
    const main = bodies.find((body) => !body.name);
    expect(main.bypass_actors).toBeUndefined();
    const checks = main.rules.find((rule) => rule.type === "required_status_checks");
    expect(checks.parameters.required_status_checks.map((check) => check.context)).toContain(
      "eval-integrity",
    );
  });
});
