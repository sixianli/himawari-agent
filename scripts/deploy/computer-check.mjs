import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";

const [configPath, runtime] = process.argv.slice(2);
const runner =
  "/opt/himawari/node_modules/@himawari-agent/agent-service/dist/capability-programs/container-pi-main.js";
const workspace = "/home/himawari/workspace";
const deadlineMs = 240000;
const owners = { a: "deploy-check-a", b: "deploy-check-b" };
const mark = `deploy-check-${randomBytes(8).toString("hex")}`;

function fail(code, detail) {
  const report = JSON.stringify({ passed: false, failure: `COMPUTER_CHECK_${code}`, detail });
  console.log(report);
  console.error(report);
  process.exit(1);
}

if (!configPath || !runtime) fail("ARGUMENT_MISSING", "computer-check.mjs <config.json> <runtime>");
const configuration = JSON.parse(readFileSync(configPath, "utf8"));
const socketPath = configuration.runPolicy?.userComputers?.socketPath;
if (typeof socketPath !== "string" || !socketPath.startsWith("/"))
  fail("SOCKET_NOT_CONFIGURED", socketPath ?? null);
if (
  !existsSync(
    `${runtime}/node_modules/@himawari-agent/agent-service/dist/capability-programs/container-pi-main.js`,
  )
)
  fail("NEW_RUNNER_MISSING", runtime);

function call(request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const chunks = [];
    socket.setTimeout(deadlineMs + 30000, () =>
      socket.destroy(new Error("COMPUTER_SOCKET_TIMEOUT")),
    );
    socket.once("error", reject);
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  });
}

async function exec(ownerId, argv, env) {
  const started = Date.now();
  const reply = await call({
    method: "exec",
    params: {
      ownerId,
      argv,
      ...(env ? { env } : {}),
      allowedDomains: [],
      runtime,
      deadlineAt: new Date(Date.now() + deadlineMs).toISOString(),
      maxOutputBytes: 1048576,
    },
  }).catch((error) => ({
    ok: false,
    error: {
      code: "COMPUTER_SOCKET_FAILED",
      detail: error instanceof Error ? error.message : String(error),
    },
  }));
  const milliseconds = Date.now() - started;
  if (!reply.ok)
    return {
      error: reply.error?.code ?? "COMPUTER_REPLY_INVALID",
      detail: String(reply.error?.detail ?? "").slice(0, 300),
      milliseconds,
    };
  return {
    exitCode: reply.result.exitCode,
    stdout: Buffer.from(reply.result.stdout, "base64").toString("utf8"),
    stderr: Buffer.from(reply.result.stderr, "base64").toString("utf8").slice(-300),
    milliseconds,
  };
}

function runnerInput(tool, access, parameters) {
  const input = {
    schemaVersion: "pi-container-runner.v1",
    tool,
    toolCallId: `deploy-check-${tool}`,
    hostId: "deploy-check",
    canonicalRootId: "deploy-check",
    workspace,
    grantRef: "deploy-check",
    grantRevision: 1,
    authorizationRef: "deploy-check",
    access,
    expiresAt: new Date(Date.now() + deadlineMs).toISOString(),
    maxOutputBytes: 65536,
    parametersJson: JSON.stringify(parameters),
  };
  return { HIMAWARI_TOOL_INPUT: JSON.stringify(input) };
}

function runnerResult(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

const checks = [];
function check(name, passed, detail) {
  checks.push({ name, passed, detail });
}

const write = await exec(owners.a, [
  "sh",
  "-c",
  'mkdir -p "$2" && printf %s "$1" > "$HOME/deploy-check.txt" && cat "$HOME/deploy-check.txt"',
  "sh",
  mark,
  workspace,
]);
check("computer_runs_commands", write.exitCode === 0 && write.stdout === mark, {
  exitCode: write.exitCode,
  error: write.error,
  detail: write.detail,
  milliseconds: write.milliseconds,
});
const kernel = await exec(owners.a, ["sh", "-c", "dmesg 2>/dev/null | head -3; uname -r"]);
check("computer_runs_under_gvisor", kernel.exitCode === 0 && /gVisor/i.test(kernel.stdout), {
  firstLine: String(kernel.stdout ?? "").split("\n")[0],
  error: kernel.error,
});
const again = await exec(owners.a, ["cat", "/home/himawari/deploy-check.txt"]);
check("computer_keeps_files_between_calls", again.exitCode === 0 && again.stdout === mark, {
  exitCode: again.exitCode,
  error: again.error,
});
const other = await exec(owners.b, [
  "sh",
  "-c",
  'test ! -e "$HOME/deploy-check.txt" && ! grep -rqsF "$1" /home /workspace /tmp /root 2>/dev/null',
  "sh",
  mark,
]);
check(
  "other_user_cannot_see_files",
  other.exitCode === 0 && !String(other.stdout ?? "").includes(mark),
  { exitCode: other.exitCode, error: other.error },
);
const direct = await exec(owners.a, [
  "sh",
  "-c",
  "curl -sS -m 15 -o /dev/null -w '%{http_code}' https://example.com/ 2>&1; echo; curl -sS -m 15 --noproxy '*' -o /dev/null -w '%{http_code}' https://example.com/ 2>&1",
]);
check(
  "network_closed_without_allowed_sites",
  direct.error === undefined && !/(^|\n)200/.test(direct.stdout),
  {
    output: String(direct.stdout ?? "")
      .replace(/\s+/g, " ")
      .slice(0, 200),
    error: direct.error,
  },
);
const written = await exec(
  owners.a,
  ["node", runner],
  runnerInput("write", "write", { path: "deploy-check.txt", content: mark }),
);
const writtenResult = runnerResult(written);
check(
  "new_release_coding_tool_writes",
  written.exitCode === 0 && writtenResult?.isError === false,
  {
    exitCode: written.exitCode,
    error: written.error,
    detail: written.detail,
    stderr: written.stderr,
    output: String(written.stdout ?? "").slice(0, 300),
  },
);
const read = await exec(
  owners.a,
  ["node", runner],
  runnerInput("read", "read", { path: "deploy-check.txt" }),
);
const readResult = runnerResult(read);
check(
  "new_release_coding_tool_reads",
  read.exitCode === 0 && readResult?.isError === false && JSON.stringify(readResult).includes(mark),
  {
    exitCode: read.exitCode,
    error: read.error,
    detail: read.detail,
    stderr: read.stderr,
    output: String(read.stdout ?? "").slice(0, 300),
  },
);
const mounted = await exec(owners.a, ["sh", "-c", 'cat "$1/deploy-check.txt"', "sh", workspace]);
check("coding_tool_file_lands_in_workspace", mounted.exitCode === 0 && mounted.stdout === mark, {
  exitCode: mounted.exitCode,
  error: mounted.error,
});
const home = await exec(
  owners.a,
  ["node", runner],
  runnerInput("bash", "write", { command: "cd ~/workspace && pwd && cat deploy-check.txt" }),
);
const homeResult = runnerResult(home);
check(
  "coding_tool_home_holds_workspace",
  home.exitCode === 0 &&
    homeResult?.isError === false &&
    JSON.stringify(homeResult).includes(workspace) &&
    JSON.stringify(homeResult).includes(mark),
  {
    exitCode: home.exitCode,
    error: home.error,
    detail: home.detail,
    stderr: home.stderr,
    output: String(home.stdout ?? "").slice(0, 300),
  },
);

const failed = checks.filter((item) => !item.passed).map((item) => item.name);
const report = JSON.stringify({
  passed: failed.length === 0,
  runtime,
  socketPath,
  checks,
  ...(failed.length ? { failure: `COMPUTER_CHECK_FAILED:${failed.join(",")}` } : {}),
});
console.log(report);
if (failed.length) console.error(report);
process.exitCode = failed.length === 0 ? 0 : 1;
