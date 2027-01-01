import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fixedTimeZone, type PushLanding, ThreadCommandService } from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import { afterEach, expect, it } from "vitest";
import {
  runBackupPush,
  runMagpiePush,
  runOutagePush,
  runTestflightPush,
  runTestPush,
} from "../../apps/admin-cli/src/index.ts";
import { ProductionOwnerNotices } from "../../apps/agent-service/src/production-owner-notices.ts";
import { startApnsStub } from "../fixtures/apns-stub.ts";
import { applePushDeployment } from "../fixtures/apple-push-deployment.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  SERVICE_AUTHORITY,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const AT = "2026-11-29T03:00:00.000Z";

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function setup() {
  const apns = await startApnsStub();
  closers.push(() => apns.close());
  const host = await applePushDeployment({ applePush: true }, closers);
  await writeFile(path.join(host.secrets, "apple-push-key.v1"), apns.signingKeyPem, {
    mode: 0o600,
  });
  const resource = await openRepository(true);
  const { repository } = resource;
  closers.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      "INSERT INTO main_threads (owner_id, agent_id, thread_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(OWNER_ID, AGENT_ID, THREAD_ID, AT);
  database.close();
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({ "notice-test@v1": new Uint8Array(32).fill(5) }),
    activeKey: { keyRef: "notice-test", kekVersion: "v1", dekVersion: "dek-v1" },
  });
  const payloads = repository.payloadStore(OWNER_ID, AGENT_ID);
  const threads = repository.threadRepository();
  const clock = { now: () => "2026-11-29T05:00:00.000Z" };
  const unreadable: string[] = [];
  const failures: unknown[] = [];
  const service = () =>
    new ProductionOwnerNotices({
      ...scope,
      stateRoot: host.stateRoot,
      threads,
      commands: new ThreadCommandService({
        repository: threads,
        clock,
        authority: () => SERVICE_AUTHORITY.product,
      }),
      payloads,
      protector,
      clock,
      locale: async () => "zh-CN",
      timeZone: fixedTimeZone("Asia/Tokyo"),
      onUnreadable: (id) => unreadable.push(id),
      onFailure: (error) => failures.push(error),
    });
  const said = async () => {
    const listed = await threads.listMessages(OWNER_ID, AGENT_ID, THREAD_ID as never, 0, 200);
    return Promise.all(
      listed
        .filter(({ id }) => id.startsWith("message:notice:"))
        .map(async ({ id, role, contentRef }) => {
          const payload = await payloads.get(contentRef);
          if (!payload) throw new Error("NOTICE_TEXT_MISSING");
          const text = await protector.unprotect({ ...scope, payload });
          return { id: id as string, role, text: new TextDecoder().decode(text) };
        }),
    );
  };
  const say = async (command: string, event?: unknown) => {
    const file = path.join(host.root, "event.json");
    if (event) await writeFile(file, JSON.stringify(event));
    const run = {
      backup: runBackupPush,
      outage: runOutagePush,
      testflight: runTestflightPush,
      magpie: runMagpiePush,
      test: runTestPush,
    }[command];
    if (!run) throw new Error(command);
    const before = apns.ofType("alert").length;
    await run(
      [
        "push",
        command,
        "--config",
        host.configPath,
        "--secret-dir",
        host.secrets,
        ...(event ? ["--event-file", file] : []),
      ],
      { origins: apns.origins },
    );
    return apns
      .ofType("alert")
      .slice(before)
      .map(
        ({ json }) =>
          json as {
            aps: { alert: { title: string; body: string } };
            himawari: { landing: PushLanding };
          },
      );
  };
  const send = async (command: string, event?: unknown) => {
    const [first] = await say(command, event);
    if (!first) throw new Error(`NOT_PUSHED ${command}`);
    return first;
  };
  const waiting = () =>
    readdir(path.join(host.stateRoot, "owner-notices")).catch(() => [] as string[]);
  return { host, service, said, say, send, waiting, unreadable, failures };
}

const unrestorable = {
  schemaVersion: 1,
  state: "failed",
  job: "drill",
  code: "DRILL_ROWS_MISMATCH",
  at: AT,
};

const behind = {
  schemaVersion: 1,
  state: "stale",
  copy: "follow",
  lastSuccessAt: "2026-11-29T02:53:00.000Z",
  at: AT,
};

it("[I-270101-37gt] every alert the host sends by itself is in the main chat, under the id its push points to", async () => {
  const s = await setup();
  const pushes = [
    await s.send("backup", unrestorable),
    await s.send("outage", {
      schemaVersion: 1,
      state: "down",
      failedChecks: 5,
      since: "2026-11-29T02:56:00.000Z",
      at: AT,
    }),
    await s.send("testflight", {
      schemaVersion: 1,
      state: "failed",
      code: "TESTFLIGHT_DAILY_RUN_FAILED",
      at: AT,
    }),
    await s.send("test"),
  ];
  expect(await s.said()).toEqual([]);

  await s.service().tick();

  const said = await s.said();
  expect(said).toHaveLength(pushes.length);
  for (const { aps, himawari } of pushes) {
    const line = said.find(
      ({ id }) => himawari.landing.to === "message" && id === himawari.landing.messageId,
    );
    expect(line?.role).toBe("system");
    expect(line?.text).toContain(`${aps.alert.title}\n${aps.alert.body}`);
  }
  expect(said.find(({ text }) => text.includes("恢复不出来"))?.text).toMatch(/^11\/29 12:00 /u);
  expect(await s.waiting()).toEqual([]);
  expect(s.failures).toEqual([]);
});

it("[I-270101-37gt] the same alert sent again, or a restart between saying and forgetting it, leaves one line", async () => {
  const s = await setup();
  await s.say("backup", behind);
  await s.service().tick();
  await s.say("backup", { ...behind, at: "2026-11-29T03:10:00.000Z" });
  await s.service().tick();
  await s.service().tick();
  expect(await s.said()).toHaveLength(1);

  await s.say("backup", {
    ...behind,
    lastSuccessAt: "2026-11-29T02:58:00.000Z",
    at: "2026-11-29T03:20:00.000Z",
  });
  await s.service().tick();
  expect(await s.said()).toHaveLength(2);
});

it("[I-270101-37gt] a file that is not a notice is reported, thrown away, and does not hold back the others", async () => {
  const s = await setup();
  const directory = path.join(s.host.stateRoot, "owner-notices");
  await mkdir(directory, { recursive: true });
  const broken = "0".repeat(32);
  await writeFile(path.join(directory, `${broken}.json`), "{");
  await s.say("backup", behind);
  await s.service().tick();
  expect(s.unreadable).toEqual([broken]);
  expect(await s.said()).toHaveLength(1);
  expect(await s.waiting()).toEqual([]);
});

it("[I-270101-37gt] what the service itself announces is in the chat before the push leaves", async () => {
  const s = await setup();
  const landing = await s.service().keep({
    kind: "model_route",
    occurrence: `down:${AT}`,
    at: AT,
    words: () => ({ title: "模型连不上", body: "正在重试" }),
  });
  expect(await s.said()).toEqual([
    {
      id: landing.to === "message" ? landing.messageId : "",
      role: "system",
      text: "11/29 12:00 模型连不上\n正在重试",
    },
  ]);
});

it("[ADR-0452-D2] what needs nothing from the owner is a line in the main chat and never a push, when it starts and when it is over", async () => {
  const s = await setup();
  const failed = { schemaVersion: 1, state: "failed", at: AT };
  const quiet: readonly (readonly [string, object])[] = [
    ["backup", behind],
    ["backup", { ...failed, job: "check", code: "BACKUP_COMMAND_FAILED" }],
    ["magpie", { ...failed, code: "MAGPIE_CHECK_FAILED" }],
    [
      "backup",
      {
        schemaVersion: 1,
        state: "recovered",
        copy: "follow",
        since: AT,
        steadyHours: 24,
        at: "2026-11-30T03:00:00.000Z",
      },
    ],
  ];
  for (const [command, event] of quiet) expect(await s.say(command, event), command).toEqual([]);
  await s.service().tick();
  const said = (await s.said()).map(({ text }) => text);
  expect(said).toHaveLength(quiet.length);
  expect(said).toContain(
    "11/29 12:00 随写随存的那份备份落后了\n它最近一次成功是 7 分钟前。别的备份还在，聊天不受影响，你不用做什么；好了会在这里说一声",
  );
  expect(said).toContain("11/30 12:00 随写随存的那份备份已恢复\n已经连续 24 小时没再落后");
});
