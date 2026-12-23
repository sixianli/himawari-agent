import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const WORK = "/home/himawari/work";
const GIVEN = "/trial";
const SETUP = `set -e
gh auth setup-git
git config --global user.name himawari-trial
git config --global user.email himawari-trial@users.noreply.github.com
git clone -q "$TRIAL_ORIGIN" ${WORK}
cd ${WORK}
git checkout -q "$TRIAL_BRANCH"
export PI_CODING_AGENT_DIR=$HOME/.pi/agent PI_SKIP_VERSION_CHECK=1
mkdir -p "$PI_CODING_AGENT_DIR"
cp ${GIVEN}/models.json ${GIVEN}/settings.json "$PI_CODING_AGENT_DIR/"
exec pi --mode rpc --approve --provider anthropic --model "$TRIAL_MODEL" --thinking high --session-dir /tmp/sessions "$@"`;

const LIMITS = ["--cpus", "2", "--memory", "3g", "--pids-limit", "512"];

export const extensionPath = (name) => `${GIVEN}/extension/node_modules/${name}`;

function run(command, args, { input, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

export async function installExtension({ image, folder, lockfiles }) {
  await mkdir(folder, { recursive: true });
  const args = [
    ...["run", "--rm", "-i", "--user", "0", ...LIMITS],
    ...["-v", `${lockfiles}:/lock:ro`, "-v", `${folder}:/out`],
    ...[image, "bash", "-c"],
    "cp /lock/package.json /lock/package-lock.json /out/ && cd /out && npm ci --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund && chmod -R a+rX /out",
  ];
  const { code, output } = await run("docker", args, { timeoutMs: 300_000 });
  if (code !== 0) throw new Error(`EXTENSION_NOT_INSTALLED ${output.slice(-800)}`);
}

export async function runTests({ image, folder, files }) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(folder, file);
    if (!target.startsWith(`${folder}${path.sep}`)) throw new Error("FILE_OUTSIDE_FOLDER");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const { code } = await run("docker", [
    ...["run", "--rm", "--network", "none", ...LIMITS],
    ...["-v", `${folder}:/check:ro`, "-w", "/check", image, "node", "--test"],
  ]);
  await rm(folder, { recursive: true, force: true });
  return code === 0;
}

export async function agentWorks(options) {
  const { image, given, name, token, origin, branch, model, task, log, limitMs } = options;
  const child = spawn(
    "docker",
    [
      ...["run", "--rm", "-i", "--name", name, ...LIMITS, "-v", `${given}:${GIVEN}:ro`],
      ...["-e", "GH_TOKEN", "-e", "ANTHROPIC_API_KEY=not-a-key"],
      ...["-e", `TRIAL_ORIGIN=${origin}`, "-e", `TRIAL_BRANCH=${branch}`],
      ...["-e", `TRIAL_MODEL=${model}`, image, "bash", "-c", SETUP, "trial"],
    ],
    { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH, GH_TOKEN: token } },
  );
  const events = createWriteStream(log);
  const send = (record) => child.stdin.write(`${JSON.stringify(record)}\n`);
  const tools = [];
  let turns = 0;
  let said = "";
  let asked = 0;
  const ended = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve("out_of_time"), limitMs);
    const finish = (how) => {
      clearTimeout(timer);
      resolve(how);
    };
    let rest = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      const lines = (rest + data).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "message_update") continue;
        events.write(`${line.replaceAll(token, "[token]")}\n`);
        if (event.type === "turn_end") turns += 1;
        if (event.type === "tool_execution_start") tools.push(event.toolName);
        if (event.type === "message_end" && event.message?.role === "assistant")
          said = (event.message.content ?? [])
            .filter(({ type }) => type === "text")
            .map(({ text }) => text)
            .join("\n");
        if (
          event.type === "extension_ui_request" &&
          ["confirm", "editor", "input", "select"].includes(event.method)
        ) {
          asked += 1;
          send({ type: "extension_ui_response", id: event.id, cancelled: true });
        }
        if (event.type === "agent_settled") finish("settled");
      }
    });
    child.stderr.on("data", (data) =>
      events.write(`${JSON.stringify({ stderr: String(data).replaceAll(token, "[token]") })}\n`),
    );
    child.once("error", () => finish("not_started"));
    child.once("close", () => finish("exited"));
    child.stdin.on("error", () => undefined);
    send({ type: "prompt", message: task });
  });
  await run("docker", ["kill", name]).catch(() => undefined);
  events.end();
  return { ended, turns, tools, asked, said: said.replaceAll(token, "[token]") };
}
