#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { heldUpSeconds } from "./stall-diagnosis.mjs";

export const STALL_LIMIT_SECONDS = 20;

const stamp = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+) \S+\s+Himawari\[(\d+):\w+\]/u;
const automationBusy = /process main thread busy for (\d+(?:\.\d+)?)s/u;
const appBusy = /\[[^\]]*:main-thread-stall\] main thread was busy for (\d+(?:\.\d+)?) s/u;
const keyboardTimeout = /Keyboard queue task timeout detected/u;

export function hostFrozenSeconds(at, seconds, host) {
  if (!host?.heartbeat || !host?.canary) return 0;
  const end = Date.parse(`${at.replace(" ", "T")}Z`);
  const start = end - seconds * 1000;
  return Math.min(
    heldUpSeconds(host.heartbeat, start, end, 2000),
    heldUpSeconds(host.canary, start, end, 5000),
  );
}

export function mainThreadStalls(text, limitSeconds = STALL_LIMIT_SECONDS, host = {}) {
  const stalls = [];
  const hostFrozen = [];
  const keyboardTimeouts = [];
  for (const line of text.split("\n")) {
    const head = stamp.exec(line);
    if (!head) continue;
    const [, at, pid] = head;
    if (keyboardTimeout.test(line)) {
      keyboardTimeouts.push({ at, pid });
      continue;
    }
    const busy = automationBusy.exec(line) ?? appBusy.exec(line);
    if (!busy) continue;
    const seconds = Number(busy[1]);
    if (seconds < limitSeconds) continue;
    const frozen = hostFrozenSeconds(at, seconds, host);
    const stall = {
      at,
      pid,
      seconds,
      source: automationBusy.test(line) ? "xctest" : "app",
      hostFrozenSeconds: Number(frozen.toFixed(1)),
      appSeconds: Number((seconds - frozen).toFixed(1)),
    };
    if (stall.appSeconds >= limitSeconds) stalls.push(stall);
    else hostFrozen.push(stall);
  }
  return { stalls, hostFrozen, keyboardTimeouts };
}

function readIfPresent(file) {
  return file && existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

function main(file, heartbeatFile, canaryFile) {
  const { stalls, hostFrozen, keyboardTimeouts } = mainThreadStalls(
    readFileSync(file, "utf8"),
    STALL_LIMIT_SECONDS,
    { heartbeat: readIfPresent(heartbeatFile), canary: readIfPresent(canaryFile) },
  );
  for (const stall of hostFrozen)
    console.log(
      `IOS_E2E_STALL_HOST_FROZEN pid=${stall.pid} seconds=${stall.seconds} source=${stall.source} at=${stall.at} host_frozen_seconds=${stall.hostFrozenSeconds} app_seconds=${stall.appSeconds}; the machine's own heartbeat and canary both stopped for that long inside this stall, so only app_seconds count against the ${STALL_LIMIT_SECONDS}-second limit`,
    );
  for (const timeout of keyboardTimeouts)
    console.log(`IOS_E2E_KEYBOARD_TIMEOUT pid=${timeout.pid} at=${timeout.at}`);
  for (const stall of stalls)
    console.log(
      `IOS_E2E_MAIN_THREAD_STALL pid=${stall.pid} seconds=${stall.seconds} source=${stall.source} at=${stall.at} host_frozen_seconds=${stall.hostFrozenSeconds} app_seconds=${stall.appSeconds}`,
    );
  if (stalls.length > 0) {
    console.log(
      `IOS_E2E_MAIN_THREAD_STALL_HELP the app's main thread was blocked for ${STALL_LIMIT_SECONDS} seconds or more, longer than any wait the end-to-end tests allow; read the stall-*.log samples next to app.log for the stack; see I-261130-ltnr`,
    );
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv[2], process.argv[3], process.argv[4]);
