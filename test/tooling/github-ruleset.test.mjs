import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repositoryRoot, "scripts/delivery-mode/github-ruleset.sh");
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
    -f) shift ;;
    --paginate) ;;
    *) endpoint="$1" ;;
  esac
  shift
done
echo "$method $endpoint" >> "$log"
if [ "$input" = "-" ]; then cat > "$FAKE_GH_DIR/body-$n"; fi
case "$method $endpoint" in
  "GET search/issues") [ -f "$FAKE_GH_DIR/no-app" ] || echo 1130 ;;
  "GET repos/sixianli/himawari-agent/issues/1130/comments"*) echo ${queueAppId} ;;
  "GET repos/sixianli/himawari-agent/rulesets") cat "$FAKE_GH_DIR/existing" 2>/dev/null || true ;;
  *) echo ok ;;
esac
`;

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(mode, existing, { noApp = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "ruleset-test-"));
  dirs.push(dir);
  writeFileSync(path.join(dir, "gh"), fakeGh);
  chmodSync(path.join(dir, "gh"), 0o755);
  if (existing) writeFileSync(path.join(dir, "existing"), `${existing}\n`);
  if (noApp) writeFileSync(path.join(dir, "no-app"), "");
  let failed = false;
  try {
    execFileSync("sh", [script, mode], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_GH_DIR: dir },
      stdio: "pipe",
    });
  } catch {
    failed = true;
  }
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
  return { calls, bodies, failed };
}

describe("规则集：只有合并队列的 App 能改 main，PR 不用和 main 同步", () => {
  for (const mode of ["fast", "full"]) {
    it(`${mode} 模式新建这条规则集：限制更新 main，只有队列的 App 能跳过，不要求分支最新`, () => {
      const { calls, bodies } = run(mode, "");
      expect(calls).toContain("POST repos/sixianli/himawari-agent/rulesets");
      const queueOnly = bodies.find((body) => body.name);
      expect(queueOnly.name).toBe("main 只许合并队列更新");
      expect(queueOnly.conditions.ref_name.include).toEqual(["refs/heads/main"]);
      expect(queueOnly.bypass_actors).toEqual([
        { actor_id: queueAppId, actor_type: "Integration", bypass_mode: "always" },
      ]);
      expect(queueOnly.rules).toEqual([{ type: "update" }]);
      if (mode === "fast")
        expect(JSON.stringify(bodies)).not.toContain('"strict_required_status_checks_policy":true');
    });
  }

  it("读不出合并队列 App 的编号时直接失败，一条规则集都不改", () => {
    const { calls, failed } = run("fast", "", { noApp: true });
    expect(failed).toBe(true);
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
  });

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
