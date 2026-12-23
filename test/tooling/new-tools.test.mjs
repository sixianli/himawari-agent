import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addedTools,
  judgeNewTools,
  TOOL_LIST_FILE,
  toolNames,
} from "../../scripts/check-new-tools.mjs";

const roots = [];
const servers = [];
afterEach(async () => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

const SCRIPTS = [
  "scripts/check-new-tools.mjs",
  "scripts/check-incident-runs.mjs",
  "scripts/github-reader.mjs",
  "scripts/pull-request-base.mjs",
  "scripts/check-incident-gates.mjs",
];
const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
const git = (cwd, args) =>
  execFileSync("git", [...identity, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const SETTINGS_COMMIT = "9d0e2769";
const real = (revision) => git(process.cwd(), ["show", `${revision}:${TOOL_LIST_FILE}`]);

const GOOD_SECTION = [
  "## 新增工具",
  "",
  "`settings_list`、`settings_change`、`settings_undo`。",
  "并不进现有工具的原因：设置属于 Himawari 自己，不是主人的规则，也不是连接的应用。",
  "容易混的工具：`rule_set`，说明里写明规则是主人对行为的要求，设置是开关和数值。",
  "",
  "## 验证",
].join("\n");

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

function repository(before, after) {
  const root = mkdtempSync(join(tmpdir(), "new-tools-"));
  roots.push(root);
  for (const script of SCRIPTS) {
    mkdirSync(dirname(join(root, script)), { recursive: true });
    copyFileSync(script, join(root, script));
  }
  write(root, TOOL_LIST_FILE, before);
  git(root, ["init", "-q", "-b", "main"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]).trim();
  write(root, TOOL_LIST_FILE, after);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "change"]);
  return { root, base, head: git(root, ["rev-parse", "HEAD"]).trim() };
}

async function github(body) {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/repos/owner/name/pulls/7") response.end(JSON.stringify({ body }));
    else {
      response.statusCode = 404;
      response.end("{}");
    }
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}`;
}

function check(root, api, base, head) {
  const event = join(root, "event.json");
  writeFileSync(
    event,
    JSON.stringify({ pull_request: { number: 7, base: { sha: base }, head: { sha: head } } }),
  );
  return new Promise((done) => {
    const child = spawn("node", [join(root, "scripts/check-new-tools.mjs")], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_API_URL: api,
        INCIDENT_RUNS_RETRY_DELAYS_MS: "1,1,1,1",
        GITHUB_REPOSITORY: "owner/name",
        GITHUB_EVENT_PATH: event,
        GH_TOKEN: "",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

describe("[ADR-0323] a PR that adds a tool says why it is not folded into an existing one", () => {
  it("finds the three settings tools the real settings PR added", () => {
    expect(addedTools(real(`${SETTINGS_COMMIT}^`), real(SETTINGS_COMMIT))).toEqual([
      "settings_change",
      "settings_list",
      "settings_undo",
    ]);
  });

  it("REVERSE: refuses the real settings change when the description has no new-tool section", async () => {
    const { root, base, head } = repository(real(`${SETTINGS_COMMIT}^`), real(SETTINGS_COMMIT));
    const result = await check(root, await github("## 为什么\n\n在聊天里改设置"), base, head);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "NEW_TOOL_REASON_MISSING tools=settings_change,settings_list,settings_undo",
    );
    expect(result.stderr).toContain("NEW_TOOL_HELP");
  });

  it("passes the real settings change once the description names each tool, the reason and an existing look-alike", async () => {
    const { root, base, head } = repository(real(`${SETTINGS_COMMIT}^`), real(SETTINGS_COMMIT));
    const result = await check(root, await github(GOOD_SECTION), base, head);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("NEW_TOOL_ADDED pr=7");
  });

  it("REVERSE: refuses a section that skips a tool, the reason, or names no existing look-alike", () => {
    const added = ["settings_list", "settings_change"];
    const existing = ["memory_create", "memory_search"];
    expect(
      judgeNewTools({
        added,
        existing,
        body: "## 新增工具\n\n`settings_list`\n并不进现有工具的原因：属于 Himawari 自己\n容易混的工具：`memory_create`",
      }),
    ).toEqual(["NEW_TOOL_NOT_NAMED tools=settings_change"]);
    expect(
      judgeNewTools({
        added,
        existing,
        body: "## 新增工具\n\n`settings_list` `settings_change`\n容易混的工具：`memory_create`",
      }),
    ).toEqual(["NEW_TOOL_WHY_MISSING tools=settings_list,settings_change"]);
    expect(
      judgeNewTools({
        added,
        existing,
        body: "## 新增工具\n\n`settings_list` `settings_change`\n并不进现有工具的原因：x\n容易混的工具：`settings_list`",
      }),
    ).toEqual([
      "NEW_TOOL_CONFUSABLE_MISSING tools=settings_list,settings_change named=settings_list",
    ]);
  });

  it("stays quiet when no tool is added, even if rows change", async () => {
    const before = real(SETTINGS_COMMIT);
    const { root, base, head } = repository(before, `${before}\n`);
    const result = await check(root, await github(""), base, head);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("NEW_TOOL_NONE pr=7");
    expect(toolNames(before)).toContain("settings_list");
  });
});
