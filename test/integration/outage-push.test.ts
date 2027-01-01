import { writeFile } from "node:fs/promises";
import path from "node:path";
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
import { applePushDeployment, sink, TOPIC } from "../fixtures/apple-push-deployment.ts";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const deployment = (options: { readonly applePush: boolean }) =>
  applePushDeployment(options, closers);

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
        title: "Himawari 现在用不了",
        body: "服务器没有响应，现在发消息会失败。先等一等就行，好了这条会自己变成“已恢复”",
      },
      "interruption-level": "time-sensitive",
    },
    himawari: { kind: "server_outage", state: "down", reason: "waiting_for_it" },
  });
  expect(downAlerts[1]?.json).toMatchObject({
    aps: { alert: { title: "Himawari can't be used right now" } },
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
      alert: { title: "Himawari 已恢复", body: "刚才约 12 分钟用不了，现在可以照常用" },
      "interruption-level": "passive",
    },
    himawari: { state: "up", reason: "settled" },
  });
  expect(upAlert?.headers["apns-priority"]).toBe("5");
  expect((downAlerts[0]?.json as { aps: object }).aps).toHaveProperty("sound", "default");
  expect((upAlert?.json as { aps: object }).aps).not.toHaveProperty("sound");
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

const BACKUP_AT = "2026-11-29T18:45:00.000Z";
const YESTERDAY = "2026-11-28T19:35:00.000Z";

async function backupAlerts() {
  const apns: ApnsStub = await startApnsStub();
  closers.push(() => apns.close());
  const paths = await deployment({ applePush: true });
  await writeFile(path.join(paths.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  return async (value: object) => {
    const before = apns.ofType("alert").length;
    const file = await event(paths.root, { schemaVersion: 1, at: BACKUP_AT, ...value });
    await runBackupPush(backupArguments(paths, file), { origins: apns.origins });
    return apns
      .ofType("alert")
      .slice(before)
      .map(({ headers, json }) => {
        const { aps, himawari } = json as {
          aps: { alert: { title: string; body: string }; sound?: string };
          himawari: { kind: string; reason: string };
        };
        return {
          ...aps.alert,
          rings: aps.sound !== undefined,
          level: (aps as Record<string, unknown>)["interruption-level"],
          reason: himawari.reason,
          same: headers["apns-collapse-id"],
        };
      });
  };
}

it("[ADR-0452-D3] rings each active iPhone only when data could really be lost: nothing new anywhere, or a backup that does not restore", async () => {
  const send = await backupAlerts();
  const nothingNew = { state: "stale", copy: "every", lastSuccessAt: YESTERDAY };
  const [chinese, english] = await send(nothingNew);
  expect(chinese).toEqual({
    title: "很久没有新的备份了",
    body: "最近一份是 23 小时前的。数据都还在，但服务器要是现在坏了，那之后的内容会丢。需要你安排修好备份",
    rings: true,
    level: "active",
    reason: "needs_you",
    same: "backup-every",
  });
  expect(english?.title).toBe("No new backup for a long time");
  expect((await send({ ...nothingNew, lastSuccessAt: null }))[0]?.body).toContain("一份备份都没有");
  expect(
    (await send({ state: "failed", job: "drill", copy: "locked", code: "DRILL_ROWS_MISMATCH" }))[0],
  ).toMatchObject({ title: "备份可能恢复不出来", rings: true, same: "backup-drill-locked" });
});

it("[ADR-0452-D4] changes the same notification in place, without a sound, once the data is safe again", async () => {
  const send = await backupAlerts();
  const over = { state: "recovered", since: YESTERDAY };
  expect((await send({ ...over, copy: "every" }))[0]).toEqual({
    title: "备份已恢复",
    body: "又有新的备份了，不用做什么",
    rings: false,
    level: "passive",
    reason: "settled",
    same: "backup-every",
  });
  expect((await send({ ...over, job: "drill", copy: "locked" }))[0]).toMatchObject({
    title: "备份已恢复",
    rings: false,
    same: "backup-drill-locked",
  });
});

it("[ADR-0452-D2] [reverse] a backup matter that needs nothing from the owner never reaches the phone", async () => {
  const send = await backupAlerts();
  for (const matter of [
    { state: "failed", job: "backup", reason: "pre-deploy", code: "BACKUP_PASSWORD_WRONG" },
    { state: "failed", job: "backup", reason: "drill", code: "BACKUP_PASSWORD_WRONG" },
    { state: "failed", job: "drill", unfinished: true, code: "RESTORE_DRILL_CUT_OFF" },
    { state: "failed", job: "check", code: "BACKUP_COMMAND_FAILED" },
    { state: "stale", lastSuccessAt: YESTERDAY },
    { state: "stale", copy: "locked", lastSuccessAt: YESTERDAY },
    { state: "stale", copy: "follow", lastSuccessAt: "2026-11-29T18:38:00.000Z" },
    { state: "uncovered", count: 3 },
    { state: "recovered", since: YESTERDAY },
    { state: "recovered", copy: "follow", since: YESTERDAY, steadyHours: 24 },
  ])
    expect(await send(matter), JSON.stringify(matter)).toEqual([]);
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
        title: "今天的 App 新版还没好",
        body: "到 07:50 还没开始做，已经重新开始，大约 80 分钟后好。你先用现在这版，好了这条会自己变",
      },
    },
    himawari: { kind: "testflight_alert", state: "failed" },
  });
  expect(english?.json).toMatchObject({
    aps: { alert: { title: "Today's new app version is not ready" } },
  });
  for (const [code, body] of [
    [
      "TESTFLIGHT_DAILY_STILL_RUNNING",
      "到 07:50 还在做，08:30 前可能装不上。你先用现在这版，好了这条会自己变",
    ],
    [
      "TESTFLIGHT_DAILY_RUN_FAILED",
      "今天的新版没做成，要修好才能装。你先用现在这版，好了这条会自己变",
    ],
    [
      "TESTFLIGHT_DAILY_DISPATCH_REFUSED_401",
      "没查到今天的新版做到哪了。你先用现在这版，好了这条会自己变",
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

  const before = apns.ofType("alert").length;
  await runTestflightPush(
    testflightArguments(paths, await event(paths.root, { schemaVersion: 1, state: "ready", at })),
    { origins: apns.origins },
  );
  const ready = apns.ofType("alert")[before];
  expect(ready?.headers["apns-collapse-id"]).toBe("testflight-alert");
  expect(ready?.json).toMatchObject({
    aps: { alert: { title: "今天的 App 新版好了" }, "interruption-level": "passive" },
  });
  expect((ready?.json as { aps: object }).aps).not.toHaveProperty("sound");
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

it("[MAGPIE-ALERT] [ADR-0452-D2] a model relay that was not upgraded never reaches the phone, and any other event is refused", async () => {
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
  expect(await send("MAGPIE_VERSION_REFUSED")).toMatchObject({ command: "push.magpie", sent: 0 });
  expect(await send("MAGPIE_CHECK_FAILED")).toMatchObject({ sent: 0 });
  await expect(send("ANYTHING_ELSE")).rejects.toThrow("PUSH_MAGPIE_EVENT_INVALID");
  expect(apns.ofType("alert")).toHaveLength(0);
});
