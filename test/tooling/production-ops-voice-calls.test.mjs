import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/operations/production-ops.sh");
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function report(calls, journal) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "production-ops-voice-calls-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "public.pem"), "public");
  const file = path.join(directory, "product.sqlite");
  const database = new DatabaseSync(file);
  database.exec(
    "CREATE TABLE voice_calls (id TEXT, thread_id TEXT, asked_at TEXT, ready_at TEXT, ended_at TEXT, end_reason TEXT, metered_micros INTEGER)",
  );
  const insert = database.prepare("INSERT INTO voice_calls VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const call of calls) insert.run(...call);
  database.close();
  const log = path.join(directory, "journal.log");
  writeFileSync(log, `${journal.join("\n")}\n`);
  const journalctl = path.join(directory, "journalctl");
  writeFileSync(journalctl, `#!/bin/sh\ncat '${log}'\n`);
  chmodSync(journalctl, 0o755);
  return spawnSync("bash", [script, "voice-calls"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HIMAWARI_OPS_PUBLIC_KEY: path.join(directory, "public.pem"),
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: file,
      HIMAWARI_OPS_JOURNALCTL: journalctl,
    },
  });
}

describe("运维动作 voice-calls：读回每通语音通话走到了哪一步", () => {
  it("列出最近 7 天每通的时间、结束原因和服务记的听见多少，别的日志和聊天编号不带出来", () => {
    const now = new Date().toISOString();
    const { stdout, status } = report(
      [
        ["11111111-aaaa", "secret-thread", now, null, now, "owner", 12],
        ["22222222-bbbb", "secret-thread", "2026-01-01T00:00:00.000Z", null, null, null, null],
      ],
      [
        '<3>{"event":"voice_call.failed","callId":"11111111-aaaa","code":"SPEECH_FAILED"}',
        '{"event":"voice_call.ended","callId":"11111111-aaaa","micSeconds":12.4,"loudestDecibels":"none"}',
        '{"event":"voice_call.sight","callId":"11111111-aaaa","pictures":9,"wordsWithPicture":2,"wordsWithoutPicture":0}',
        '{"event":"voice-call.asked_ahead","runId":"run-1","outcome":"used"}',
        '{"event":"model.asked_again","runId":"run-1","modelRef":"normal"}',
        '{"event":"device.standby","what":"woke","confidence":912}',
        '{"event":"http.slow_request","path":"secret"}',
      ],
    );
    expect(status).toBe(0);
    expect(stdout).toContain("OPS_VOICE_CALLS rows=1");
    expect(stdout).toContain('"call":"11111111"');
    expect(stdout).toContain('"end_reason":"owner"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"voice_call.ended"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"voice_call.failed"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"voice_call.sight"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"voice-call.asked_ahead"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"model.asked_again"');
    expect(stdout).toContain('OPS_VOICE_CALL_LOG {"event":"device.standby","what":"woke"');
    expect(stdout).not.toContain("22222222");
    expect(stdout).not.toContain("secret");
  });
});
