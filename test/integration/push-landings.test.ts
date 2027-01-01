import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  ownerNoticeMessageId,
  type PushLanding,
  type PushReason,
} from "@himawari-agent/application";
import { expect, it } from "vitest";
import { BACKUP_ALERT_PUSH_KIND } from "../../apps/admin-cli/src/backup-push-command.ts";
import {
  alertPayload,
  SERVER_OUTAGE_PUSH_KIND,
} from "../../apps/admin-cli/src/outage-push-command.ts";
import { TESTFLIGHT_ALERT_PUSH_KIND } from "../../apps/admin-cli/src/testflight-push-command.ts";
import {
  applePushAlertPayload,
  applePushDataExportPayload,
  applePushDeviceSignedInPayload,
  applePushMcpGrantPayload,
  applePushModelRoutePayload,
  applePushOpenRequestPayload,
  applePushVaultApprovalPayload,
  applePushVaultCodePayload,
} from "../../apps/agent-service/src/production-apple-push.ts";

const ROOT = new URL("../../", import.meta.url).pathname;
const SHARED_WITH_THE_APP =
  "../../clients/apple/Tests/HimawariCoreTests/Fixtures/push-landings.json";
const words = { title: "title", body: "body" };
const line: PushLanding = { to: "message", messageId: ownerNoticeMessageId("1") };
const notice = { ...words, state: "down", landing: line } as const;
const broadcast = (kind: string, reason: PushReason = "needs_you") =>
  alertPayload({ kind, reason, collapseId: kind, words: () => words }, "zh-CN", line);
const queued = (kind: "reminder" | "approval" | "run", landing: PushLanding) =>
  applePushAlertPayload({ ...words, kind, reason: "needs_you", landing, tag: kind, actions: [] });

const everyPush = [
  queued("reminder", { to: "message", messageId: "message:1", threadId: "thread:main" }),
  queued("reminder", {
    to: "message",
    messageId: "message:2",
    threadId: "thread:project",
    projectId: "project:1",
  }),
  queued("reminder", { to: "tasks" }),
  queued("approval", { to: "approval", approvalRequestId: "approval:1" }),
  queued("run", { to: "run", runId: "run:1", threadId: "thread:main" }),
  applePushOpenRequestPayload({ ...words, tag: "t", actionId: "a", ownerPresence: false }),
  applePushDeviceSignedInPayload({ ...words, deviceId: "device:1" }),
  applePushDataExportPayload({ ...words, exportId: "export:1" }),
  applePushVaultApprovalPayload({ ...words, requestId: "vault:1" }),
  applePushVaultCodePayload({ ...words, requestId: "code:1" }),
  applePushMcpGrantPayload({ ...words, grantId: "grant:1" }),
  applePushModelRoutePayload(notice),
  applePushModelRoutePayload({ ...notice, state: "up" }),
  broadcast(SERVER_OUTAGE_PUSH_KIND),
  broadcast(SERVER_OUTAGE_PUSH_KIND, "settled"),
  broadcast(BACKUP_ALERT_PUSH_KIND),
  broadcast(TESTFLIGHT_ALERT_PUSH_KIND),
  broadcast("push_test"),
].map(
  (payload) =>
    JSON.parse(payload) as {
      aps: { sound?: string; "interruption-level": string };
      notificationId?: string;
      himawari: { kind: string; landing?: PushLanding; reason?: PushReason };
    },
);

async function sources(): Promise<readonly { file: string; text: string }[]> {
  const files: string[] = [];
  for (const group of ["apps", "packages"])
    for (const name of await readdir(path.join(ROOT, group))) {
      const source = path.join(ROOT, group, name, "src");
      const entries = await readdir(source, { recursive: true }).catch(() => []);
      files.push(
        ...entries
          .filter((entry) => entry.endsWith(".ts"))
          .map((entry) => path.join(source, entry)),
      );
    }
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(file, "utf8") })));
}

const KIND_NAMED = /[A-Z_]*PUSH_KIND = "([a-z_]+)"/gu;
const ALERT_BUILT = /JSON\.stringify\(\{\s*aps: \{\s*alert\b[\s\S]*?\n {2,4}\}\)/gu;

function without(said: "landing" | "reason", text: string): readonly string[] {
  return [...text.matchAll(ALERT_BUILT)]
    .map(([block]) => block)
    .filter((block) => !new RegExp(`\\b${said}\\b`, "u").test(block));
}

it("[I-270101-37gt] every push sent to the phone says where a tap on it leads, and the app reads the same examples", async () => {
  const all = await sources();
  const named = all.flatMap(({ text }) => [...text.matchAll(KIND_NAMED)].map(([, kind]) => kind));
  expect(named.length).toBeGreaterThan(9);
  const shown = new Set(everyPush.map(({ himawari }) => himawari.kind));
  expect(named.filter((kind) => !shown.has(kind as string))).toEqual([]);
  expect(all.flatMap(({ text }) => [...text.matchAll(ALERT_BUILT)]).length).toBe(9);
  expect(
    all.filter(({ text }) => without("landing", text).length > 0).map(({ file }) => file),
  ).toEqual([]);
  for (const { himawari } of everyPush) expect(himawari.landing, himawari.kind).toBeDefined();
  await expect(`${JSON.stringify(everyPush, null, 2)}\n`).toMatchFileSnapshot(SHARED_WITH_THE_APP);
});

it("[I-270101-37gt] the scan catches a push that is built without a landing", () => {
  const built = `  return JSON.stringify({
    aps: {
      alert: { title, body },
    },
    himawari: { v: 1, kind: "new_kind", actions: [] },
  });`;
  expect(without("landing", built)).toHaveLength(1);
  expect(without("landing", built.replace("actions", 'landing: { to: "tasks" }, actions'))).toEqual(
    [],
  );
});

it("[ADR-0452-D1] every push sent to the phone says why it may light up the lock screen, and one that is over does so silently", async () => {
  const all = await sources();
  expect(
    all.filter(({ text }) => without("reason", text).length > 0).map(({ file }) => file),
  ).toEqual([]);
  for (const { aps, himawari, notificationId } of everyPush) {
    expect(["needs_you", "waiting_for_it", "settled"], himawari.kind).toContain(himawari.reason);
    const over = himawari.reason === "settled";
    expect(aps.sound === undefined, himawari.kind).toBe(over);
    expect(aps["interruption-level"] === "passive", himawari.kind).toBe(over);
    if (!["device_signed_in", "data_export"].includes(himawari.kind))
      expect(notificationId, himawari.kind).toMatch(/^[A-Za-z0-9_-]{1,64}$/u);
  }
  expect(everyPush.filter(({ himawari }) => himawari.reason === "settled")).toHaveLength(2);
});

it("[ADR-0452-D1] [reverse] the scan catches a push that is built without a reason", () => {
  const built = `  return JSON.stringify({
    aps: {
      alert: { title, body },
    },
    himawari: { v: 1, kind: "new_kind", landing, actions: [] },
  });`;
  expect(without("reason", built)).toHaveLength(1);
  expect(without("reason", built.replace("landing", "reason, landing"))).toEqual([]);
});

const WORDS_FOR_THE_OWNER =
  /const (\w*TEXT) = \{[\s\S]*?\n\} as const satisfies Record<PushLocale/gu;
const SAYS_SOMETHING_TO_THE_OWNER = /PUSH_KIND = |NOTICE_KIND = |broadcastAlert\(|PUSH_TEXT = /u;
const INSIDE_NAMES =
  /Cloudflare|Magpie|restic|rclone|Litestream|跟写|上锁|快照|机外|健康检查|做梦|片段总结|出包|追従|ロック|スナップショット|ヘルスチェック|\blocked copy|live copy|snapshot|health check|HTTP|\$\{code\}/giu;

function insideNames(text: string): readonly string[] {
  return [...text.matchAll(WORDS_FOR_THE_OWNER)].flatMap(([block]) =>
    [...block.matchAll(INSIDE_NAMES)].map(([name]) => name),
  );
}

it("[ADR-0452-D6] no words sent to the owner name a part only the developers know", async () => {
  const speaking = (await sources()).filter(({ text }) => SAYS_SOMETHING_TO_THE_OWNER.test(text));
  const spoken = speaking.flatMap(({ text }) =>
    [...text.matchAll(WORDS_FOR_THE_OWNER)].map(([, name]) => name),
  );
  expect(spoken).toEqual(
    expect.arrayContaining([
      "APPLE_PUSH_TEXT",
      "BACKUP_ALERT_TEXT",
      "MODEL_REFUSAL_TEXT",
      "PUSH_TEXT",
      "SERVER_OUTAGE_TEXT",
      "TEXT",
    ]),
  );
  for (const { file, text } of speaking) expect(insideNames(text), file).toEqual([]);
});

it("[ADR-0452-D6] [reverse] the words that were on the lock screen on 2027-01-01 are caught", () => {
  const sentThatDay = `const TEXT = {
  "zh-CN": {
    title: "Himawari 的跟写备份落后了",
    body: "Cloudflare 跟写的那份已经 5 分钟没跟上",
  },
} as const satisfies Record<PushLocale, unknown>;`;
  expect(insideNames(sentThatDay)).toEqual(["跟写", "Cloudflare", "跟写"]);
});
