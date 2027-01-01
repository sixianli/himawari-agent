import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, expect, it } from "vitest";
import {
  runAdminCli,
  runBackupPush,
  runMagpiePush,
  runOutagePush,
  runTestflightPush,
  runTestPush,
} from "../../apps/admin-cli/src/index.ts";
import { type ApnsStub, startApnsStub } from "../fixtures/apns-stub.ts";

const TOPIC = "win.siyi.himawari.app";
const START = "2026-11-27T01:00:00.000Z";
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function sink() {
  let text = "";
  return {
    stream: new Writable({
      write(chunk, _encoding, done) {
        text += String(chunk);
        done();
      },
    }),
    text: () => text,
  };
}

async function deployment(options: { readonly applePush: boolean }) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "himawari-outage-push-")));
  closers.push(() => rm(root, { recursive: true, force: true }));
  const source = JSON.parse(
    await readFile(new URL("./fixtures/file-summary/configuration.json", import.meta.url), "utf8"),
  );
  const stateRoot = path.join(root, "state");
  const config = {
    ...source,
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    memory: { ...source.memory, storagePath: path.join(stateRoot, "data", "memory") },
    ...(options.applePush
      ? {
          secretReferences: [
            ...source.secretReferences,
            { ref: "apple-push-key", version: "v1", purpose: "apple-push", scope: "agent" },
          ],
          runPolicy: {
            ...source.runPolicy,
            applePush: {
              secretRef: "apple-push-key",
              teamId: "TEAM123456",
              keyId: "KEY1234567",
              topics: [TOPIC],
              environments: ["development", "production"],
            },
          },
        }
      : {}),
  };
  const configPath = path.join(root, "config.json");
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const errors = sink();
  expect(await runAdminCli(["init", "--config", configPath], sink().stream, errors.stream)).toBe(0);
  const secrets = path.join(root, "secrets");
  await mkdir(secrets, { mode: 0o700 });
  const database = openQualifiedDatabase(path.join(stateRoot, "data", "product.sqlite"));
  try {
    database.pragma("foreign_keys = OFF");
    const device = database.prepare(
      `INSERT INTO paired_devices (
        id, owner_id, agent_id, revision, kind, name, release_channel, device_public_key,
        confirm_public_key, status, supported_actions, web_device_id, web_session_id,
        paired_at, confirmed_at, revoked_at, last_seen_at, companion_of
      ) VALUES (?, ?, ?, 1, 'iphone', ?, 'direct', ?, ?, ?, '[]', 'web-device', 'web-session',
        ?, ?, CASE WHEN ? = 'revoked' THEN ? END, NULL, NULL)`,
    );
    const registration = database.prepare(
      `INSERT INTO apns_registrations (
        id, owner_id, agent_id, device_id, push_type, activity_ref, token, environment,
        topic, locale, status, failure_code, created_at, updated_at, last_delivered_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, 'production', ?, ?, ?, NULL, ?, ?, NULL)`,
    );
    const add = (
      id: string,
      deviceStatus: string,
      pushType: string,
      status: string,
      locale: string,
      topic = TOPIC,
    ) => {
      const deviceId = `dev_${id.padEnd(22, "x")}`;
      device.run(
        deviceId,
        config.ownerId,
        config.agentId,
        id,
        `key-${id}`,
        `confirm-${id}`,
        deviceStatus,
        START,
        START,
        deviceStatus,
        START,
      );
      registration.run(
        `apn_${id.padEnd(22, "x")}`,
        config.ownerId,
        config.agentId,
        deviceId,
        pushType,
        id.padEnd(64, "0"),
        topic,
        locale,
        status,
        START,
        START,
      );
    };
    add("a1", "active", "alert", "active", "zh-CN");
    add("b2", "active", "alert", "active", "en");
    add("c3", "revoked", "alert", "active", "zh-CN");
    add("d4", "active", "alert", "disabled", "zh-CN");
    add("e5", "active", "widgets", "active", "zh-CN");
    add("f6", "active", "alert", "active", "ja", "other.topic.app");
  } finally {
    database.close();
  }
  return { root, configPath, secrets, stateRoot };
}

async function event(root: string, value: unknown) {
  const file = path.join(root, "outage.json");
  await writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

function outageArguments(paths: { configPath: string; secrets: string }, eventFile: string) {
  return [
    "push",
    "outage",
    "--config",
    paths.configPath,
    "--secret-dir",
    paths.secrets,
    "--event-file",
    eventFile,
  ];
}

it("[OUTAGE-1] tells each active iPhone the server is down, then replaces it with the recovery", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });

  const down = await event(paths.root, {
    schemaVersion: 1,
    state: "down",
    failedChecks: 5,
    since: "2026-11-27T02:00:00.000Z",
    at: "2026-11-27T02:04:00.000Z",
  });
  expect(await runOutagePush(outageArguments(paths, down), { origins: apns.origins })).toEqual({
    outputSchemaVersion: 1,
    command: "push.outage",
    state: "down",
    registrations: 2,
    sent: 2,
    failures: [],
  });
  const downAlerts = apns.ofType("alert");
  expect(downAlerts.map((alert) => alert.path)).toEqual([
    `/3/device/${"a1".padEnd(64, "0")}`,
    `/3/device/${"b2".padEnd(64, "0")}`,
  ]);
  expect(downAlerts[0]?.headers).toMatchObject({
    "apns-topic": TOPIC,
    "apns-priority": "10",
    "apns-collapse-id": "server-outage",
    "apns-expiration": String(Date.parse("2026-11-27T02:04:00.000Z") / 1_000 + 86_400),
  });
  expect(downAlerts[0]?.json).toMatchObject({
    aps: {
      alert: {
        title: "Himawari 服务器没有响应",
        body: "健康检查已连续 5 次没有通过，恢复后会再通知你",
      },
      "interruption-level": "time-sensitive",
    },
    himawari: { kind: "server_outage", state: "down" },
  });
  expect(downAlerts[1]?.json).toMatchObject({
    aps: { alert: { title: "Himawari's server is not responding" } },
  });

  const up = await event(paths.root, {
    schemaVersion: 1,
    state: "up",
    failedChecks: 12,
    since: "2026-11-27T02:00:00.000Z",
    at: "2026-11-27T02:12:00.000Z",
  });
  const refused = sink();
  expect(
    await runAdminCli(
      ["push", "outage", "--config", paths.configPath],
      sink().stream,
      refused.stream,
    ),
  ).toBe(1);
  expect(JSON.parse(refused.text())).toEqual({ error: { code: "PUSH_ARGUMENT_INVALID" } });
  expect(await runOutagePush(outageArguments(paths, up), { origins: apns.origins })).toMatchObject({
    state: "up",
    sent: 2,
  });
  const upAlert = apns.ofType("alert")[2];
  expect(upAlert?.headers["apns-collapse-id"]).toBe("server-outage");
  expect(upAlert?.json).toMatchObject({
    aps: {
      alert: { title: "Himawari 服务器已恢复", body: "从第一次检查失败到恢复，约 12 分钟" },
      "interruption-level": "active",
    },
    himawari: { state: "up" },
  });
});

it("[OUTAGE-2] reports a retryable failure so systemd tries again, and sends nothing for a broken event", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const valid = {
    schemaVersion: 1,
    state: "down",
    failedChecks: 5,
    since: "2026-11-27T02:00:00.000Z",
    at: "2026-11-27T02:04:00.000Z",
  };
  apns.respond = () => ({ status: 503, reason: "ServiceUnavailable" });
  await expect(
    runOutagePush(outageArguments(paths, await event(paths.root, valid)), {
      origins: apns.origins,
    }),
  ).rejects.toThrow("PUSH_OUTAGE_RETRY");

  const before = apns.requests.length;
  for (const broken of [
    "not json",
    { ...valid, schemaVersion: 2 },
    { ...valid, state: "maybe" },
    { ...valid, failedChecks: 0 },
    { ...valid, since: "2026-11-27T03:00:00.000Z" },
    { ...valid, at: "yesterday" },
    { schemaVersion: 1, state: "uncovered", count: 0, at: valid.at },
    { schemaVersion: 1, state: "uncovered", count: "/home/someone/secret.txt", at: valid.at },
  ])
    await expect(
      runOutagePush(outageArguments(paths, await event(paths.root, broken)), {
        origins: apns.origins,
      }),
    ).rejects.toThrow("PUSH_OUTAGE_EVENT_INVALID");
  expect(apns.requests.length).toBe(before);
});

it("[OUTAGE-3] does nothing when Apple push is not configured", async () => {
  const paths = await deployment({ applePush: false });
  const file = await event(paths.root, {
    schemaVersion: 1,
    state: "down",
    failedChecks: 5,
    since: "2026-11-27T02:00:00.000Z",
    at: "2026-11-27T02:04:00.000Z",
  });
  const output = sink();
  expect(await runAdminCli(outageArguments(paths, file), output.stream, sink().stream)).toBe(0);
  expect(JSON.parse(output.text())).toEqual({
    outputSchemaVersion: 1,
    command: "push.outage",
    state: "down",
    skipped: "APPLE_PUSH_NOT_CONFIGURED",
  });
});

it("[PUSH-TEST-1] sends a push labeled as a test to each active iPhone, apart from the outage notice", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const testArguments = [
    "push",
    "test",
    "--config",
    paths.configPath,
    "--secret-dir",
    paths.secrets,
  ];
  expect(
    await runTestPush(testArguments, {
      origins: apns.origins,
      now: () => Date.parse("2026-11-29T08:00:00.000Z"),
    }),
  ).toEqual({
    outputSchemaVersion: 1,
    command: "push.test",
    registrations: 2,
    sent: 2,
    failures: [],
    devices: [
      {
        environment: "production",
        topic: "win.siyi.himawari.app",
        locale: "zh-CN",
        createdAt: "2026-11-27T01:00:00.000Z",
        updatedAt: "2026-11-27T01:00:00.000Z",
        lastDeliveredAt: null,
        result: "sent",
      },
      {
        environment: "production",
        topic: "win.siyi.himawari.app",
        locale: "en",
        createdAt: "2026-11-27T01:00:00.000Z",
        updatedAt: "2026-11-27T01:00:00.000Z",
        lastDeliveredAt: null,
        result: "sent",
      },
    ],
  });
  const alerts = apns.ofType("alert");
  expect(alerts.map((alert) => alert.path)).toEqual([
    `/3/device/${"a1".padEnd(64, "0")}`,
    `/3/device/${"b2".padEnd(64, "0")}`,
  ]);
  expect(alerts[0]?.headers).toMatchObject({
    "apns-collapse-id": "push-test",
    "apns-expiration": String(Date.parse("2026-11-29T08:00:00.000Z") / 1_000 + 3_600),
  });
  expect(alerts[0]?.json).toMatchObject({
    aps: {
      alert: {
        title: "Himawari 测试推送",
        body: "这是一条测试推送，收到说明推送通道正常，不用处理",
      },
      "interruption-level": "active",
    },
    himawari: { kind: "push_test", tag: "push-test" },
  });
  expect(alerts[1]?.json).toMatchObject({ aps: { alert: { title: "Himawari test push" } } });

  const refused = sink();
  expect(await runAdminCli([...testArguments, "--extra"], sink().stream, refused.stream)).toBe(1);
  expect(JSON.parse(refused.text())).toEqual({ error: { code: "PUSH_ARGUMENT_INVALID" } });
  expect(apns.ofType("alert")).toHaveLength(2);
});

it("[PUSH-TEST-2] skips without sending when Apple push is not configured", async () => {
  const paths = await deployment({ applePush: false });
  expect(
    await runTestPush([
      "push",
      "test",
      "--config",
      paths.configPath,
      "--secret-dir",
      paths.secrets,
    ]),
  ).toEqual({ outputSchemaVersion: 1, command: "push.test", skipped: "APPLE_PUSH_NOT_CONFIGURED" });
});

function backupArguments(paths: { configPath: string; secrets: string }, eventFile: string) {
  return [
    "push",
    "backup",
    "--config",
    paths.configPath,
    "--secret-dir",
    paths.secrets,
    "--event-file",
    eventFile,
  ];
}

it("[BACKUP-ALERT-1] tells each active iPhone a backup, a drill or the snapshot check failed, or that backups went stale", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const at = "2026-11-29T18:45:00.000Z";
  const failed = await event(paths.root, {
    schemaVersion: 1,
    state: "failed",
    job: "backup",
    reason: "pre-deploy",
    code: "BACKUP_REPOSITORY_UNREACHABLE",
    at,
  });
  expect(await runBackupPush(backupArguments(paths, failed), { origins: apns.origins })).toEqual({
    outputSchemaVersion: 1,
    command: "push.backup",
    state: "failed",
    registrations: 2,
    sent: 2,
    failures: [],
  });
  const [chinese, english] = apns.ofType("alert");
  expect(chinese?.headers).toMatchObject({
    "apns-topic": TOPIC,
    "apns-collapse-id": "backup-alert",
    "apns-expiration": String(Date.parse(at) / 1_000 + 86_400),
  });
  expect(chinese?.json).toMatchObject({
    aps: {
      alert: {
        title: "Himawari 备份没有成功",
        body: "上线前备份失败（BACKUP_REPOSITORY_UNREACHABLE）。服务器上的数据不受影响，下一次备份会再试",
      },
      "interruption-level": "active",
    },
    himawari: { kind: "backup_alert", state: "failed" },
  });
  expect(english?.json).toMatchObject({
    aps: { alert: { title: "Himawari's backup did not finish" } },
  });

  const drill = await event(paths.root, {
    schemaVersion: 1,
    state: "failed",
    job: "drill",
    code: "DRILL_ROWS_MISMATCH",
    at,
  });
  await runBackupPush(backupArguments(paths, drill), { origins: apns.origins });
  expect(apns.ofType("alert")[2]?.json).toMatchObject({
    aps: { alert: { title: "Himawari 恢复演练没有通过" } },
  });

  const stale = await event(paths.root, {
    schemaVersion: 1,
    state: "stale",
    lastSuccessAt: "2026-11-28T03:35:00.000Z",
    at: "2026-11-29T03:00:00.000Z",
  });
  await runBackupPush(backupArguments(paths, stale), { origins: apns.origins });
  expect(apns.ofType("alert")[4]?.json).toMatchObject({
    aps: { alert: { title: "Himawari 很久没有备份了", body: "已经 23 小时没有成功的备份" } },
    himawari: { state: "stale" },
  });

  const locked = await event(paths.root, {
    schemaVersion: 1,
    state: "stale",
    copy: "locked",
    lastSuccessAt: "2026-11-28T03:35:00.000Z",
    at: "2026-11-29T03:00:00.000Z",
  });
  await runBackupPush(backupArguments(paths, locked), { origins: apns.origins });
  expect(apns.ofType("alert")[6]?.json).toMatchObject({
    aps: { alert: { body: "Cloudflare 上锁的那份：已经 23 小时没有成功的备份" } },
  });

  const behind = await event(paths.root, {
    schemaVersion: 1,
    state: "stale",
    copy: "follow",
    lastSuccessAt: "2026-11-29T02:53:00.000Z",
    at: "2026-11-29T03:00:00.000Z",
  });
  await runBackupPush(backupArguments(paths, behind), { origins: apns.origins });
  expect(apns.ofType("alert")[8]?.json).toMatchObject({
    aps: {
      alert: {
        title: "Himawari 的跟写备份落后了",
        body: "Cloudflare 跟写的那份已经 7 分钟没跟上。聊天不受影响，连上后会自己补齐，其他备份照常",
      },
    },
  });

  const never = await event(paths.root, {
    schemaVersion: 1,
    state: "stale",
    lastSuccessAt: null,
    at,
  });
  await runBackupPush(backupArguments(paths, never), { origins: apns.origins });
  expect(apns.ofType("alert")[10]?.json).toMatchObject({
    aps: { alert: { body: "还没有一次成功的备份" } },
  });

  const uncovered = await event(paths.root, { schemaVersion: 1, state: "uncovered", count: 3, at });
  await runBackupPush(backupArguments(paths, uncovered), { origins: apns.origins });
  expect(apns.ofType("alert")[12]?.json).toMatchObject({
    aps: {
      alert: {
        title: "Himawari 有文件没备份",
        body: "3 个文件既没进备份，也没登记为不用备，需要检查。其他数据已经备好",
      },
    },
    himawari: { kind: "backup_alert", state: "uncovered" },
  });
});

it("[BACKUP-ALERT-2] sends nothing for a broken backup event and says when Apple push is not configured", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const valid = {
    schemaVersion: 1,
    state: "failed",
    job: "backup",
    reason: "manual",
    code: "BACKUP_PASSWORD_WRONG",
    at: "2026-11-29T18:45:00.000Z",
  };
  for (const broken of [
    "not json",
    { ...valid, schemaVersion: 2 },
    { ...valid, state: "maybe" },
    { ...valid, job: "restore" },
    { ...valid, reason: "weekly" },
    { schemaVersion: 1, state: "stale", copy: "third", lastSuccessAt: null, at: valid.at },
    { ...valid, code: "the restic password is hunter2" },
    { schemaVersion: 1, state: "stale", lastSuccessAt: "2026-11-30T00:00:00.000Z", at: valid.at },
    { ...valid, at: "yesterday" },
  ])
    await expect(
      runBackupPush(backupArguments(paths, await event(paths.root, broken)), {
        origins: apns.origins,
      }),
    ).rejects.toThrow("PUSH_BACKUP_EVENT_INVALID");
  expect(apns.requests.length).toBe(0);

  const plain = await deployment({ applePush: false });
  const output = sink();
  expect(
    await runAdminCli(
      backupArguments(plain, await event(plain.root, valid)),
      output.stream,
      sink().stream,
    ),
  ).toBe(0);
  expect(JSON.parse(output.text())).toEqual({
    outputSchemaVersion: 1,
    command: "push.backup",
    state: "failed",
    skipped: "APPLE_PUSH_NOT_CONFIGURED",
  });
});

function testflightArguments(paths: { configPath: string; secrets: string }, eventFile: string) {
  return [
    "push",
    "testflight",
    "--config",
    paths.configPath,
    "--secret-dir",
    paths.secrets,
    "--event-file",
    eventFile,
  ];
}

it("[TESTFLIGHT-ALERT-1] tells each active iPhone when today's TestFlight build did not start, is still running or failed", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const at = "2026-12-12T22:50:00.000Z";
  const retried = await event(paths.root, {
    schemaVersion: 1,
    state: "failed",
    code: "TESTFLIGHT_DAILY_NOT_TRIGGERED_RETRIED",
    at,
  });
  expect(
    await runTestflightPush(testflightArguments(paths, retried), { origins: apns.origins }),
  ).toEqual({
    outputSchemaVersion: 1,
    command: "push.testflight",
    state: "failed",
    registrations: 2,
    sent: 2,
    failures: [],
  });
  const [chinese, english] = apns.ofType("alert");
  expect(chinese?.headers).toMatchObject({
    "apns-topic": TOPIC,
    "apns-collapse-id": "testflight-alert",
    "apns-expiration": String(Date.parse(at) / 1_000 + 43_200),
  });
  expect(chinese?.json).toMatchObject({
    aps: {
      alert: {
        title: "今天的 TestFlight 包还没准备好",
        body: "07:50 查到今天没有出包，已重新触发，约 80 分钟后再查",
      },
    },
    himawari: { kind: "testflight_alert", state: "failed" },
  });
  expect(english?.json).toMatchObject({
    aps: { alert: { title: "Today's TestFlight build is not ready" } },
  });
  for (const [code, body] of [
    ["TESTFLIGHT_DAILY_STILL_RUNNING", "07:50 还在出包，可能赶不上 08:30"],
    ["TESTFLIGHT_DAILY_RUN_FAILED", "今天的出包失败了，需要看一下运行记录"],
    [
      "TESTFLIGHT_DAILY_DISPATCH_REFUSED_401",
      "出包的定时检查报错（TESTFLIGHT_DAILY_DISPATCH_REFUSED_401），需要看一下",
    ],
  ] as const) {
    const before = apns.ofType("alert").length;
    await runTestflightPush(
      testflightArguments(
        paths,
        await event(paths.root, { schemaVersion: 1, state: "failed", code, at }),
      ),
      { origins: apns.origins },
    );
    expect(apns.ofType("alert")[before]?.json).toMatchObject({ aps: { alert: { body } } });
  }
});

it("[TESTFLIGHT-ALERT-2] sends nothing for a broken TestFlight event and says when Apple push is not configured", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const valid = {
    schemaVersion: 1,
    state: "failed",
    code: "TESTFLIGHT_DAILY_RUN_FAILED",
    at: "2026-12-12T22:50:00.000Z",
  };
  for (const broken of [
    "not json",
    { ...valid, schemaVersion: 2 },
    { ...valid, state: "ok" },
    { ...valid, code: "the token is hunter2" },
    { ...valid, at: "yesterday" },
  ])
    await expect(
      runTestflightPush(testflightArguments(paths, await event(paths.root, broken)), {
        origins: apns.origins,
      }),
    ).rejects.toThrow("PUSH_TESTFLIGHT_EVENT_INVALID");
  expect(apns.requests.length).toBe(0);

  const plain = await deployment({ applePush: false });
  const output = sink();
  expect(
    await runAdminCli(
      testflightArguments(plain, await event(plain.root, valid)),
      output.stream,
      sink().stream,
    ),
  ).toBe(0);
  expect(JSON.parse(output.text())).toEqual({
    outputSchemaVersion: 1,
    command: "push.testflight",
    state: "failed",
    skipped: "APPLE_PUSH_NOT_CONFIGURED",
  });
});

it("[MAGPIE-ALERT] says that a new Magpie was not taken or could not be looked for, and sends nothing for any other event", async () => {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const at = "2026-12-30T19:10:00.000Z";
  const send = async (code: string) => {
    const arguments_ = testflightArguments(
      paths,
      await event(paths.root, { schemaVersion: 1, state: "failed", code, at }),
    );
    return runMagpiePush(["push", "magpie", ...arguments_.slice(2)], { origins: apns.origins });
  };
  expect(await send("MAGPIE_VERSION_REFUSED")).toMatchObject({ command: "push.magpie", sent: 2 });
  expect(await send("MAGPIE_CHECK_FAILED")).toMatchObject({ sent: 2 });
  const titles = JSON.stringify(apns.ofType("alert").map(({ json }) => json));
  expect(titles).toContain("Magpie 新版没换上");
  expect(titles).toContain("Magpie 自动升级没查成");
  await expect(send("ANYTHING_ELSE")).rejects.toThrow("PUSH_MAGPIE_EVENT_INVALID");
  expect(apns.ofType("alert")).toHaveLength(4);
});
