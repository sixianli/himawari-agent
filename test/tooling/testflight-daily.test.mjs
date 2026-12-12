import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = path.resolve(import.meta.dirname, "../..");
const installer = path.join(
  root,
  "scripts/operations/testflight-daily/install-testflight-daily.sh",
);
const directories = [];
const token = `github_pat_${"b".repeat(40)}`;

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const instance = path.join(root, "scripts/delivery-mode/instances/andy-production.json");

function install(input, extra = ["--instance", instance]) {
  const prefix = mkdtempSync(path.join(os.tmpdir(), "testflight-daily-"));
  directories.push(prefix);
  const result = spawnSync("bash", [installer, "install", ...extra], {
    encoding: "utf8",
    input,
    env: { ...process.env, TESTFLIGHT_DAILY_ROOT: prefix, TESTFLIGHT_DAILY_SYSTEMCTL: "true" },
  });
  return { prefix, result };
}

const workflowsDirectory = path.join(root, ".github/workflows");
const workflows = readdirSync(workflowsDirectory)
  .filter((name) => name.endsWith(".yml"))
  .map((name) => [name, parse(readFileSync(path.join(workflowsDirectory, name), "utf8"))]);
const register = JSON.parse(
  readFileSync(path.join(root, "scripts/ci/schedule-register.json"), "utf8"),
);

describe("每天 TestFlight 出包不靠 GitHub 定时触发（I-261205-eiit）", () => {
  it("每个用 schedule 的工作流都在登记表里写明“晚几小时也无妨”，登记表里没有多余的行", () => {
    const scheduled = workflows
      .filter(([, workflow]) => workflow.on?.schedule)
      .map(([name]) => name);
    expect(scheduled.sort()).toEqual(Object.keys(register.lateOk).sort());
  });
  it("TestFlight 工作流没有 schedule，只能手动或由生产机定时器触发；每日触发时没改 App 就不出", () => {
    const workflow = workflows.find(([name]) => name === "testflight.yml")[1];
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.on.workflow_dispatch.inputs.daily.type).toBe("boolean");
    expect(workflow.jobs.upload.if).toContain("inputs.daily");
    expect(workflow.jobs.upload.if).toContain("needs.changes.outputs.client == 'true'");
    expect(workflow.jobs.claim.if).toContain("inputs.daily");
  });
});

describe("install-testflight-daily.sh", () => {
  it("令牌只放在 root 才能读的文件里，装两个准点定时器：05:30 触发、07:50 自查（JST）", () => {
    const { prefix, result } = install(`${token}\n`);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("TESTFLIGHT_DAILY_INSTALLED");
    const tokenPath = path.join(prefix, "etc/himawari-testflight-daily/github-token");
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(tokenPath)).mode & 0o777).toBe(0o700);
    const units = path.join(prefix, "etc/systemd/system");
    const read = (name) => readFileSync(path.join(units, name), "utf8");
    expect(read("himawari-testflight-daily-trigger.timer")).toContain(
      "OnCalendar=*-*-* 05:30:00 Asia/Tokyo",
    );
    expect(read("himawari-testflight-daily-verify.timer")).toContain(
      "OnCalendar=*-*-* 07:50:00 Asia/Tokyo",
    );
    expect(read("himawari-testflight-daily-trigger.timer")).toContain("Persistent=true");
    expect(read("himawari-testflight-daily-trigger.service")).toContain(
      "himawari-testflight-daily trigger --token-file /etc/himawari-testflight-daily/github-token",
    );
    expect(read("himawari-testflight-daily-verify.service")).toContain("ProtectSystem=strict");
    expect(existsSync(path.join(prefix, "usr/local/sbin/himawari-testflight-daily"))).toBe(true);
    for (const file of readdirSync(units)) expect(read(file)).not.toContain(token);
    const push = read("himawari-testflight-push.service");
    expect(push).toContain("--kind testflight");
    expect(push).toContain("--event-file /var/lib/himawari-testflight-daily/alert.json");
    expect(read("himawari-testflight-push.path")).toContain(
      "PathChanged=/var/lib/himawari-testflight-daily/alert.json",
    );
    expect(read("himawari-testflight-daily-verify.service")).toContain(
      "--state-dir /var/lib/himawari-testflight-daily",
    );
  });
  it("不说是哪台生产机的配置就不装", () => {
    const { prefix, result } = install(`${token}\n`, []);
    expect(result.status).toBe(64);
    expect(result.stderr).toContain("TESTFLIGHT_DAILY_INSTANCE_MISSING");
    expect(existsSync(path.join(prefix, "etc/himawari-testflight-daily"))).toBe(false);
  });
  it("systemd 认得这两个钟点，并且按东京时间算", () => {
    const check = spawnSync("systemd-analyze", ["calendar", "*-*-* 05:30:00 Asia/Tokyo"], {
      encoding: "utf8",
    });
    if (check.error) return;
    expect(check.stdout).toContain("Asia/Tokyo");
    expect(check.stdout).toMatch(/Next elapse: \w{3} \d{4}-\d{2}-\d{2} 20:30:00 UTC/u);
  });
  it("不像 GitHub 令牌的输入不装，什么都不留下", () => {
    const { prefix, result } = install("not-a-token\n");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("TESTFLIGHT_DAILY_TOKEN_INVALID");
    expect(existsSync(path.join(prefix, "etc/himawari-testflight-daily"))).toBe(false);
    mkdirSync(prefix, { recursive: true });
  });
  it("不给令牌也不装", () => {
    const { result } = install("");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("TESTFLIGHT_DAILY_TOKEN_MISSING");
  });
});
