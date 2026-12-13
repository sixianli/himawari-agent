#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const STALL_LIMIT_SECONDS = 20;

const stamp = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+) \S+\s+Himawari\[(\d+):\w+\]/u;
const automationBusy = /process main thread busy for (\d+(?:\.\d+)?)s/u;
const appBusy = /\[[^\]]*:main-thread-stall\] main thread was busy for (\d+(?:\.\d+)?) s/u;
const keyboardTimeout = /Keyboard queue task timeout detected/u;

export function mainThreadStalls(text, limitSeconds = STALL_LIMIT_SECONDS) {
  const stalls = [];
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
    if (seconds >= limitSeconds)
      stalls.push({ at, pid, seconds, source: automationBusy.test(line) ? "xctest" : "app" });
  }
  return { stalls, keyboardTimeouts };
}

function main(file) {
  const { stalls, keyboardTimeouts } = mainThreadStalls(readFileSync(file, "utf8"));
  for (const timeout of keyboardTimeouts)
    console.log(`IOS_E2E_KEYBOARD_TIMEOUT pid=${timeout.pid} at=${timeout.at}`);
  for (const stall of stalls)
    console.log(
      `IOS_E2E_MAIN_THREAD_STALL pid=${stall.pid} seconds=${stall.seconds} source=${stall.source} at=${stall.at}`,
    );
  if (stalls.length > 0) {
    console.log(
      `IOS_E2E_MAIN_THREAD_STALL_HELP the app's main thread was blocked for ${STALL_LIMIT_SECONDS} seconds or more, longer than any wait the end-to-end tests allow; read the stall-*.log samples next to app.log for the stack; see I-261130-ltnr`,
    );
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
