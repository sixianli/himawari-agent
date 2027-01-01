import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { ownerNoticeMessageId, type PushLanding } from "@himawari-agent/application";
import { expect, it } from "vitest";
import { BACKUP_ALERT_PUSH_KIND } from "../../apps/admin-cli/src/backup-push-command.ts";
import { MAGPIE_ALERT_PUSH_KIND } from "../../apps/admin-cli/src/magpie-push-command.ts";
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
  applePushMemoryBackgroundPayload,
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
const broadcast = (kind: string) =>
  alertPayload({ kind, collapseId: kind, words: () => words }, "zh-CN", line);
const queued = (kind: "reminder" | "approval" | "run", landing: PushLanding) =>
  applePushAlertPayload({ ...words, kind, landing, tag: kind, actions: [] });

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
  applePushMemoryBackgroundPayload(notice),
  broadcast(SERVER_OUTAGE_PUSH_KIND),
  broadcast(BACKUP_ALERT_PUSH_KIND),
  broadcast(TESTFLIGHT_ALERT_PUSH_KIND),
  broadcast(MAGPIE_ALERT_PUSH_KIND),
  broadcast("push_test"),
].map((payload) => JSON.parse(payload) as { himawari: { kind: string; landing?: PushLanding } });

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

function withoutLanding(text: string): readonly string[] {
  return [...text.matchAll(ALERT_BUILT)]
    .map(([block]) => block)
    .filter((block) => !/\blanding\b/u.test(block));
}

it("[I-270101-37gt] every push sent to the phone says where a tap on it leads, and the app reads the same examples", async () => {
  const all = await sources();
  const named = all.flatMap(({ text }) => [...text.matchAll(KIND_NAMED)].map(([, kind]) => kind));
  expect(named.length).toBeGreaterThan(10);
  const shown = new Set(everyPush.map(({ himawari }) => himawari.kind));
  expect(named.filter((kind) => !shown.has(kind as string))).toEqual([]);
  expect(all.flatMap(({ text }) => [...text.matchAll(ALERT_BUILT)]).length).toBe(10);
  expect(all.filter(({ text }) => withoutLanding(text).length > 0).map(({ file }) => file)).toEqual(
    [],
  );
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
  expect(withoutLanding(built)).toHaveLength(1);
  expect(withoutLanding(built.replace("actions", 'landing: { to: "tasks" }, actions'))).toEqual([]);
});
