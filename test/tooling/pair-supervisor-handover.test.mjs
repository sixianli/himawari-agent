import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const supervisor = path.resolve(
  "scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs",
);
const asRoot = process.getuid?.() === 0;
const serviceAccount = asRoot ? { uid: 65534, gid: 65534 } : {};
const running = [];
const directories = [];

afterEach(() => {
  for (const child of running.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function release(root, name, { agentExitsAfterMs, agentOnTerm, worker = true } = {}) {
  const prefix = path.join(root, name);
  mkdirSync(path.join(prefix, "bin"), { recursive: true });
  const body = (role, exitAfter, onTerm) =>
    [
      "#!/bin/sh",
      `echo '{"component":"fake","event":"started","role":"${role}","release":"${name}","config":"'"$2"'","args":"'"$*"'","standby":"'"$HIMAWARI_AGENT_STANDBY"'"}'`,
      onTerm ? `trap '${onTerm}' TERM` : "trap 'exit 0' TERM",
      exitAfter ? `sleep ${exitAfter / 1000}; exit 3` : "while :; do sleep 0.05; done",
    ].join("\n");
  if (worker) {
    const workerCommand = path.join(prefix, "bin", "himawari-execution-worker");
    writeFileSync(workerCommand, worker === true ? body("worker") : worker);
    chmodSync(workerCommand, 0o755);
  }
  writeFileSync(
    path.join(prefix, "bin", "himawari-agent-service"),
    body("agent", agentExitsAfterMs, agentOnTerm),
  );
  chmodSync(path.join(prefix, "bin", "himawari-agent-service"), 0o755);
  return prefix;
}

function setup({ oldRelease } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "pair-handover-"));
  directories.push(root);
  chmodSync(root, 0o755);
  const handoverFile = path.join(root, "handover.json");
  const old = oldRelease ? oldRelease(root) : release(root, "old");
  const oldConfig = oldRelease ? path.join(root, "old.json") : "/etc/himawari/old.json";
  const child = spawn(
    process.execPath,
    [
      supervisor,
      "--prefix",
      old,
      "--config",
      oldConfig,
      "--worker-token-file",
      "/var/lib/token.json",
      "--handover-file",
      handoverFile,
    ],
    { stdio: ["ignore", "pipe", "pipe"], ...serviceAccount },
  );
  running.push(child);
  const lines = [];
  let buffered = "";
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    const parts = buffered.split("\n");
    buffered = parts.pop() ?? "";
    for (const part of parts) if (part.trim()) lines.push(JSON.parse(part));
  });
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  const waitFor = async (predicate, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = lines.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`timed out waiting; saw ${JSON.stringify(lines.map((line) => line.event))}`);
  };
  const request = (body) => {
    writeFileSync(handoverFile, JSON.stringify(body), { mode: 0o644 });
    chmodSync(handoverFile, 0o644);
    child.kill("SIGUSR2");
  };
  return { root, child, lines, exited, waitFor, request };
}

const started = (role, release) => (line) =>
  line.event === "started" && line.role === role && line.release === release;
const event =
  (name, fields = {}) =>
  (line) =>
    line.event === name && Object.entries(fields).every(([key, value]) => line[key] === value);

describe("pair supervisor hands the service over between releases", () => {
  it("starts the new pair beside the running one, then retires the old pair and keeps serving", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    const next = release(pair.root, "new");
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: next,
      config: "/etc/himawari/new.json",
    });
    await pair.waitFor(event("pair.next_started", { requestId: "r1" }));
    expect(pair.lines.find(started("agent", "new")).config).toBe("/etc/himawari/new.json");
    expect(pair.lines.find(started("agent", "new")).standby).toBe("1");
    expect(pair.lines.find(started("agent", "old")).standby).toBe("");
    expect(pair.lines.some(event("pair.child_exit"))).toBe(false);
    pair.request({ requestId: "r2", action: "retire-current" });
    const retired = await pair.waitFor(event("pair.retired"));
    const exits = pair.lines.filter(event("pair.child_exit"));
    expect(exits.map((line) => [line.name, line.generation])).toEqual([
      ["agent", retired.generation],
      ["worker", retired.generation],
    ]);
    expect(pair.child.exitCode).toBeNull();
    pair.child.kill("SIGTERM");
    expect(await pair.exited).toBe(0);
    const stops = pair.lines.filter(event("pair.child_stop_requested")).slice(-2);
    expect(stops.every((line) => line.generation === retired.current)).toBe(true);
  });

  it("stops only the new pair when the deploy aborts it", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "new"),
      config: "/etc/himawari/new.json",
    });
    const next = await pair.waitFor(event("pair.next_started"));
    pair.request({ requestId: "r2", action: "abort-next" });
    await pair.waitFor(
      event("pair.next_aborted", { requestId: "r2", generation: next.generation }),
    );
    const exits = pair.lines.filter(event("pair.child_exit"));
    expect(exits.every((line) => line.generation === next.generation)).toBe(true);
    expect(exits).toHaveLength(2);
    expect(pair.child.exitCode).toBeNull();
  });

  it("keeps the running pair when the new agent dies while standing by", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "broken", { agentExitsAfterMs: 200 }),
      config: "/etc/himawari/new.json",
    });
    await pair.waitFor(event("pair.next_failed", { name: "agent" }));
    pair.request({ requestId: "r2", action: "retire-current" });
    await pair.waitFor(
      event("pair.handover_rejected", { requestId: "r2", code: "PAIR_HANDOVER_NO_NEXT" }),
    );
    expect(pair.child.exitCode).toBeNull();
    expect(pair.lines.filter(event("pair.child_exit", { name: "agent" }))).toHaveLength(1);
  });

  it("lets the retiring agent finish the step-time wait it announced before killing it", async () => {
    let runtime;
    const pair = setup({
      oldRelease: (root) => {
        runtime = path.join(root, "runtime-old");
        mkdirSync(runtime, { mode: 0o777 });
        chmodSync(runtime, 0o777);
        writeFileSync(path.join(root, "old.json"), JSON.stringify({ runtimeDirectory: runtime }), {
          mode: 0o644,
        });
        const marker = path.join(runtime, "agent-service.handover-stop");
        const plan = path.join(runtime, "agent-service.stop-plan.json");
        return release(root, "old", {
          agentOnTerm: `[ -f ${marker} ] && echo "{\\"waitMs\\":8000}" > ${plan}; sleep 33; exit 0`,
        });
      },
    });
    await pair.waitFor(started("agent", "old"));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "new"),
      config: "/etc/himawari/new.json",
    });
    await pair.waitFor(event("pair.next_started", { requestId: "r1" }));
    pair.request({ requestId: "r2", action: "retire-current" });
    const retiring = await pair.waitFor(event("pair.retiring", { requestId: "r2" }));
    expect(retiring.handoverStop).toBe(true);
    const extended = await pair.waitFor(event("pair.retire_extended"), 34000);
    expect(extended.waitMs).toBe(8000);
    await pair.waitFor(event("pair.retired"), 12000);
    expect(pair.lines.some(event("pair.retire_timeout"))).toBe(false);
    const agentExit = pair.lines.find(
      event("pair.child_exit", { name: "agent", generation: retiring.generation }),
    );
    expect(agentExit.signal ?? null).toBeNull();
    expect(pair.child.exitCode).toBeNull();
  }, 60000);

  it("[I-261223-0wu0] tells the leaving release in its own directory although both releases share one config file", async () => {
    const directories = {};
    const pair = setup({
      oldRelease: (root) => {
        for (const name of ["old", "new"]) {
          directories[name] = path.join(root, `runtime-${name}`);
          mkdirSync(directories[name]);
          chmodSync(directories[name], 0o777);
        }
        writeFileSync(
          path.join(root, "old.json"),
          JSON.stringify({ runtimeDirectory: directories.old }),
          { mode: 0o644 },
        );
        return release(root, "old");
      },
    });
    await pair.waitFor(started("agent", "old"));
    const shared = path.join(pair.root, "old.json");
    writeFileSync(shared, JSON.stringify({ runtimeDirectory: directories.new }));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "new"),
      config: shared,
    });
    await pair.waitFor(event("pair.next_started", { requestId: "r1" }));
    pair.request({ requestId: "r2", action: "retire-current" });
    await pair.waitFor(event("pair.retired"));
    expect(readdirSync(directories.old)).toEqual(["agent-service.handover-stop"]);
    expect(readdirSync(directories.new)).toEqual([]);
  });

  it("[ADR 0411] runs only the agent of a release that ships no worker, and both programs again after going back to one that does", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "new", { worker: false }),
      config: "/etc/himawari/new.json",
    });
    const next = await pair.waitFor(event("pair.next_started", { requestId: "r1" }));
    pair.request({ requestId: "r2", action: "retire-current" });
    await pair.waitFor(event("pair.retired"));
    const spawned = (generation) =>
      pair.lines.filter(event("pair.child_spawned", { generation })).map((line) => line.name);
    expect(spawned(next.generation)).toEqual(["agent"]);
    expect(pair.lines.find(started("agent", "new")).args).toBe(
      "--config /etc/himawari/new.json --profile production",
    );
    expect(pair.child.exitCode).toBeNull();
    pair.request({
      requestId: "r3",
      action: "start-next",
      prefix: release(pair.root, "back"),
      config: "/etc/himawari/old.json",
    });
    const back = await pair.waitFor(event("pair.next_started", { requestId: "r3" }));
    await pair.waitFor(started("worker", "back"));
    await pair.waitFor(started("agent", "back"));
    expect(spawned(back.generation)).toEqual(["worker", "agent"]);
    for (const role of ["worker", "agent"])
      expect(pair.lines.find(started(role, "back")).args).toBe(
        "--config /etc/himawari/old.json --worker-token-file /var/lib/token.json --profile production",
      );
    pair.request({ requestId: "r4", action: "retire-current" });
    await pair.waitFor(event("pair.retired", { current: back.generation }));
    pair.child.kill("SIGTERM");
    expect(await pair.exited).toBe(0);
  });

  it("[ADR 0411] the placeholder worker says it is ready, waits, and leaves when told to", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    pair.request({
      requestId: "r1",
      action: "start-next",
      prefix: release(pair.root, "new", {
        worker: `#!/bin/sh\nexec '${process.execPath}' '${path.resolve("apps/execution-worker/src/main.ts")}' "$@"\n`,
      }),
      config: "/etc/himawari/new.json",
    });
    await pair.waitFor(event("startup.step", { component: "execution-worker", step: "qualified" }));
    await pair.waitFor(event("service.ready", { component: "execution-worker" }));
    pair.request({ requestId: "r2", action: "retire-current" });
    await pair.waitFor(event("pair.retired"));
    expect(pair.child.exitCode).toBeNull();
    pair.child.kill("SIGTERM");
    expect(await pair.exited).toBe(0);
    expect(pair.lines.some(event("service.stopped", { component: "execution-worker" }))).toBe(true);
    expect(pair.lines.filter(event("pair.child_exit", { name: "worker" })).at(-1).code).toBe(0);
  });

  it("refuses a request file that others can write", async () => {
    const pair = setup();
    await pair.waitFor(started("agent", "old"));
    writeFileSync(path.join(pair.root, "handover.json"), "{}");
    chmodSync(path.join(pair.root, "handover.json"), 0o666);
    pair.child.kill("SIGUSR2");
    await pair.waitFor(event("pair.handover_rejected", { code: "PAIR_HANDOVER_FILE_UNSAFE" }));
    expect(pair.child.exitCode).toBeNull();
  });
});
