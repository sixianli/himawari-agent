import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

const repository = path.resolve(import.meta.dirname, "../..");
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function pushHistory(prepare) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "production-ops-push-history-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "public.pem"), "public");
  const journalctl = path.join(directory, "journalctl");
  writeFileSync(
    journalctl,
    `#!/bin/bash
case "$*" in
  *"-u himawari-prod.service"*)
    echo '{"timestamp":"2027-01-01T01:00:00.000Z","event":"apple-push.delivery","pushType":"alert","outcome":"model_route.sent"}'
    echo '{"timestamp":"2027-01-01T01:00:01.000Z","event":"apple-push.delivery","pushType":"alert","outcome":"badge.sent"}'
    echo '{"timestamp":"2027-01-01T01:00:02.000Z","event":"apple-push.delivery","pushType":"alert","outcome":"device_action.sent"}' ;;
  *"-t himawari-follow-check"*)
    echo '2027-01-01T11:21:00+00:00 host himawari-follow-check[1]: BACKUP_FOLLOW_BEHIND {"behindSeconds": 343}'
    echo '2027-01-01T11:21:01+00:00 host himawari-follow-check[1]: BACKUP_ALERT_SENT stale'
    echo '2027-01-01T11:22:00+00:00 host himawari-follow-check[2]: BACKUP_FOLLOW_BEHIND {"behindSeconds": 403}' ;;
  *"-t himawari-testflight-push"*)
    echo '2027-01-01T07:50:00+09:00 host himawari-testflight-push[1]: {"outputSchemaVersion":1,"command":"push.testflight","state":"failed","sent":1}' ;;
esac
`,
  );
  chmodSync(journalctl, 0o755);
  const file = path.join(directory, "product.sqlite");
  const database = new DatabaseSync(file);
  prepare(database);
  database.close();
  return spawnSync(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), "push-history"],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HIMAWARI_OPS_PUBLIC_KEY: path.join(directory, "public.pem"),
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_JOURNALCTL: journalctl,
        HIMAWARI_OPS_DATABASE: file,
      },
    },
  );
}

describe("运维 push-history", () => {
  it("每条推送写明它说的消息在不在主对话里看得见，不印编号", () => {
    const { stdout, status } = pushHistory((database) =>
      database.exec(`
        CREATE TABLE main_threads (thread_id TEXT);
        CREATE TABLE threads (id TEXT, origin TEXT);
        CREATE TABLE thread_messages (id TEXT, role TEXT, message_status TEXT, internal INTEGER, committed_at TEXT, thread_id TEXT);
        CREATE TABLE web_push_outbox (owner_id TEXT, agent_id TEXT, source_key TEXT, kind TEXT, source_ref TEXT, thread_id TEXT, created_at TEXT);
        CREATE TABLE web_push_attempts (owner_id TEXT, agent_id TEXT, source_key TEXT, status TEXT, last_code TEXT, updated_at TEXT);
        INSERT INTO main_threads VALUES ('secret-main');
        INSERT INTO threads VALUES ('secret-main', 'owner'), ('secret-sub', 'subthread');
        INSERT INTO thread_messages VALUES ('secret-message', 'agent', 'committed', 0, '2027-01-01T01:00:00.000Z', 'secret-main'),
          ('message:notice:secret', 'system', 'committed', 0, '2027-01-01T04:00:00.000Z', 'secret-main'),
          ('secret-other', 'system', 'committed', 0, '2027-01-01T05:00:00.000Z', 'secret-main');
        INSERT INTO web_push_outbox VALUES
          ('o', 'a', 'said:7:secret', 'reminder', 'secret-message', 'secret-main', '2027-01-01T01:00:01.000Z'),
          ('o', 'a', 'run:secret-run:completed', 'run', 'secret-run', 'secret-sub', '2027-01-01T02:00:00.000Z'),
          ('o', 'a', 'said:7:held', 'reminder', 'secret-message', 'secret-main', '2027-01-01T03:00:00.000Z');
        INSERT INTO web_push_attempts VALUES
          ('o', 'a', 'said:7:secret', 'sent', NULL, '2027-01-01T01:00:02.000Z'),
          ('o', 'a', 'run:secret-run:completed', 'sent', NULL, '2027-01-01T02:00:02.000Z'),
          ('o', 'a', 'said:7:held', 'suppressed', NULL, '2027-01-01T03:00:02.000Z');
      `),
    );
    expect(status).toBe(0);
    expect(stdout).toContain(
      '"source":"said","run_end":null,"in_main":1,"thread_origin":"owner","message":"agent/committed/shown"',
    );
    expect(stdout).toContain(
      '"source":"run","run_end":"completed","in_main":0,"thread_origin":"subthread","message":null',
    );
    expect(stdout).toContain(
      'OPS_PUSHES held_back_by_utc_day {"day":"2027-01-01","kind":"reminder","n":1}',
    );
    expect(stdout).toContain("OPS_PUSHES system_line rows=1");
    expect(stdout).toContain(
      'OPS_PUSHES system_line {"said_at":"2027-01-01T04:00:00.000Z","in_main":1,"status":"committed","seen":"shown"}',
    );
    expect(stdout).not.toContain("secret");
  });

  it("没进队列直接发的系统提醒也列出来，角标更新不算", () => {
    const { stdout } = pushHistory(() => undefined);
    expect(stdout).toContain(
      'OPS_PUSHES direct "timestamp":"2027-01-01T01:00:00.000Z" "outcome":"model_route.sent"',
    );
    expect(stdout).toContain(
      'OPS_PUSHES direct "timestamp":"2027-01-01T01:00:02.000Z" "outcome":"device_action.sent"',
    );
    expect(stdout).not.toContain("badge.sent");
    expect(stdout).toContain(
      "OPS_PUSHES alert himawari-follow-check 2027-01-01T11:21:01+00:00 BACKUP_ALERT_SENT stale",
    );
    expect(stdout).toContain(
      "OPS_PUSHES behind himawari-follow-check checks=2 first=2027-01-01T11:21:00+00:00 last=2027-01-01T11:22:00+00:00",
    );
    expect(stdout).toContain(
      'OPS_PUSHES alert himawari-testflight-push 2027-01-01T07:50:00+09:00 "command":"push.testflight","state":"failed"',
    );
  });

  it("读不到表时报错误原文，不说成 0 条", () => {
    const { stdout } = pushHistory(() => undefined);
    expect(stdout).toContain("OPS_PUSHES queued ERROR no such table");
    expect(stdout).not.toContain("queued rows=0");
  });
});
