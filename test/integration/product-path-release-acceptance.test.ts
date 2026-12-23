import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ExecutionRecord,
  ProductPathDevice,
  type StreamEvent,
  type ThreadDetail,
} from "../fixtures/product-path-device-client.ts";
import {
  installProductPath,
  type ModelScript,
  type ProductPathInstallation,
  repositoryRoot,
} from "../fixtures/product-path-harness.ts";
import { ACCEPTANCE_SELECTABLE_MODELS } from "../fixtures/release-acceptance-models.ts";

const enabled = process.env["HIMAWARI_PRODUCT_PATH_E2E"] === "1";
const productDescribe = enabled ? describe : describe.skip;
const outputDirectory = path.resolve(
  repositoryRoot,
  process.env["HIMAWARI_PRODUCT_PATH_OUTPUT"] ?? ".ci-output/product-path",
);

export const RELEASE_ACCEPTANCE_RECORD_SCHEMA = "himawari-release-acceptance.v1";
const RELEASE_ACCEPTANCE_SCENARIOS = [
  "accept-search-approval",
  "accept-search-toggle",
  "accept-news-search",
  "accept-long-answer",
  "accept-run-command-needs-computer",
  "accept-unrelated-no-memory",
  "accept-model-switch",
  "accept-delete-round",
  "accept-reminders-page",
  "accept-actions-page",
  "accept-files-page",
  "accept-slow-memory-search",
  "accept-file-writing-progress",
  "accept-progress-without-state",
  "accept-memory-page",
  "accept-memory-export",
  "accept-export-requires-login",
  "accept-after-restart",
  "accept-run-longer-than-a-round",
] as const;

const RUN_COMMAND_REQUEST = "请统计行数";
const SEARCH_BATCH_REQUEST = "请查东京和大阪今天的天气";
const APPROVAL_FOLLOW_UP_LIMIT_MS = 10_000;
const RUN_COMMAND_OUTPUT = "CODING_COMPUTER_UNAVAILABLE";
const UNRELATED_REQUEST = "写到一个pdf文件";
const PLAIN_ANSWER = "普通回答已完成";
const SLOW_MEMORY_SEARCH_DELAY_MS = 3_500;
const SLOW_MEMORY_SEARCH_REQUEST = "把上周记下的读书笔记整理成一页";
const WRITE_GAME_REQUEST = "写一个简易小游戏";
const WRITE_GAME_STREAM_MS = 12_000;
const WRITING_PROGRESS_FIRST_SHOWN_MS = 2_000;
const UNMATCHED_MEMORY_QUERY = "毫无关联xqzvk";
const GAME_FILE = {
  path: "game.html",
  content: Array.from(
    { length: 400 },
    (_, index) => `<p data-row="${index + 1}">${"接咖啡".repeat(8)}</p>`,
  ).join("\n"),
};
const LONG_ANSWER_END = "长回答验收到此结束";
const LONG_ANSWER = [
  ...Array.from(
    { length: 600 },
    (_, index) => `第${index + 1}段：这一段用来检查很长的回答能否从头到尾完整显示。`,
  ),
  LONG_ANSWER_END,
].join("\n\n");
const TOOL_ANSWER = "工具返回：";
const DELETED_WORD = "暗号zyxquartz";
const LONG_RUN_REQUEST = "把这四份材料逐份核对完";
const LONG_RUN_ANSWER = "四份材料都核对完了";
const LONG_RUN_STEPS = 4;
const LONG_RUN_STEP_MS = 8_000;
const LONG_RUN_ROUND_MS = 20_000;
const LONG_RUN_ROUND_NOTE = "不会因为时间长掐断你";
let longRunStep = 0;

const releaseAcceptanceScript: ModelScript = ({ lastUserText, toolResults, hasTools }) => {
  if (hasTools && (lastUserText.includes(LONG_RUN_REQUEST) || longRunStep > 0)) {
    longRunStep += 1;
    if (longRunStep <= LONG_RUN_STEPS)
      return {
        kind: "tool",
        name: "read",
        arguments: { path: `material-${longRunStep}.md` },
        streamMs: LONG_RUN_STEP_MS,
      };
    longRunStep = 0;
    return { kind: "text", text: LONG_RUN_ANSWER };
  }
  if (lastUserText.includes(WRITE_GAME_REQUEST) && toolResults.length === 0)
    return { kind: "tool", name: "write", arguments: GAME_FILE, streamMs: WRITE_GAME_STREAM_MS };
  if (lastUserText.includes(SEARCH_BATCH_REQUEST) && toolResults.length === 0)
    return {
      kind: "tools",
      calls: [
        { name: "web_search", arguments: { query: "Tokyo weather today", limit: 3 } },
        { name: "web_search", arguments: { query: "Osaka weather today", limit: 3 } },
      ],
    };
  if (lastUserText.includes("联网搜索今天的新闻") && toolResults.length === 0)
    return {
      kind: "tool",
      name: "web_search",
      arguments: { query: "today top world news headlines", limit: 5 },
    };
  if (lastUserText.includes(RUN_COMMAND_REQUEST) && toolResults.length === 0)
    return {
      kind: "tool",
      name: "bash",
      arguments: { command: `printf 'lines=%s\\n' "$(seq 1 37 | wc -l | tr -d ' ')"` },
    };
  if (toolResults.length > 0)
    return { kind: "text", text: `${TOOL_ANSWER}${toolResults.join("\n")}` };
  if (lastUserText.includes("长回答")) return { kind: "text", text: LONG_ANSWER };
  return { kind: "text", text: PLAIN_ANSWER };
};

let installation: ProductPathInstallation;
let device: ProductPathDevice;
let mainThreadId: string;
const results: Array<{
  scenario: string;
  status: "passed" | "failed";
  error?: string;
  answerMs?: number;
}> = [];
const answerTimes = new Map<string, number>();
const evidence: Record<string, unknown> = {};

async function scenario(name: string, body: () => Promise<void>) {
  try {
    await body();
    const answerMs = answerTimes.get(name);
    results.push({
      scenario: name,
      status: "passed",
      ...(answerMs === undefined ? {} : { answerMs }),
    });
  } catch (error) {
    results.push({ scenario: name, status: "failed", error: String(error) });
    throw error;
  }
}

async function until<T>(
  probe: () => Promise<T | undefined>,
  what: string,
  timeoutMs: number,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`PRODUCT_PATH_TIMEOUT ${what}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"]);

interface Turn {
  readonly runId: string;
  readonly sentAt: number;
}

async function sendTurn(text: string): Promise<Turn> {
  const sentAt = Date.now();
  const { runIdsBefore } = await device.send(mainThreadId, text);
  const runId = await until(
    async () =>
      (await device.thread(mainThreadId)).runs.find((run) => !runIdsBefore.has(run.runId))?.runId,
    `run for ${text}`,
    60_000,
  );
  return { runId, sentAt };
}

async function answerOf(turn: Turn, timeoutMs: number): Promise<string> {
  const detail = await until(
    async () => {
      const current = await device.thread(mainThreadId);
      const run = current.runs.find((item) => item.runId === turn.runId);
      if (!run || !TERMINAL_RUN.has(run.status)) return undefined;
      return current;
    },
    `answer for ${turn.runId}`,
    timeoutMs,
  );
  const run = detail.runs.find((item) => item.runId === turn.runId);
  expect(run?.status, `run ${turn.runId}`).toBe("completed");
  return agentText(detail, turn.runId);
}

async function agentText(detail: ThreadDetail, runId: string) {
  const replies = detail.messages.filter(
    (message) => message.role === "agent" && message.runId === runId,
  );
  expect(replies.length, `agent reply for ${runId}`).toBeGreaterThan(0);
  for (const reply of replies) expect(reply.status).toBe("committed");
  const texts = await device.texts(replies.map((reply) => reply.contentRef));
  return replies.map((reply) => texts[reply.contentRef] ?? "").join("\n");
}

async function pendingFor(runId: string) {
  return (await device.approvals("pending")).filter((approval) => approval.intent.runId === runId);
}

async function approveWhenAsked(turn: Turn, timeoutMs: number) {
  const outcome = await until(
    async () => {
      const pending = await pendingFor(turn.runId);
      if (pending.length > 0) return { pending };
      const run = (await device.thread(mainThreadId)).runs.find(
        (item) => item.runId === turn.runId,
      );
      return run && TERMINAL_RUN.has(run.status) ? { pending } : undefined;
    },
    `approval or answer for ${turn.runId}`,
    timeoutMs,
    250,
  );
  for (const approval of outcome.pending) await device.approve(approval);
  return outcome.pending.length;
}

function toolRecords(records: readonly ExecutionRecord[], name: string) {
  return records.filter((record) => record.kind === "tool" && record.name === name);
}

async function expectNewsSearch(text: string) {
  const turn = await sendTurn(text);
  const answer = await answerOf(turn, 120_000);
  expect(answer).toContain(TOOL_ANSWER);
  const refusedByQuota = answer.includes('"error":"WEB_SEARCH_RATE_LIMITED"');
  evidence[`search quota used up: ${text}`] = refusedByQuota;
  if (!refusedByQuota) expect(answer).toContain("https://");
  expect(await pendingFor(turn.runId)).toEqual([]);
  const records = await device.execution(mainThreadId, turn.runId);
  expect(toolRecords(records, "web_search").length).toBeGreaterThan(0);
}

async function searchAuthorization() {
  return device.read<{
    enabled: boolean;
    available: boolean;
    revision: number;
    recipients: unknown;
  }>("v2", "search.authorization.read");
}

async function setSearchAuthorization(enabled: boolean) {
  const current = await searchAuthorization();
  expect(current.available).toBe(true);
  await device.command(
    "search.authorization.set",
    { expectedRevision: current.revision, enabled, recipients: current.recipients },
    "high",
  );
  await until(
    async () => ((await searchAuthorization()).enabled === enabled ? true : undefined),
    `search authorization ${enabled}`,
    30_000,
    250,
  );
}

function writingBytes(records: readonly ExecutionRecord[]) {
  const counts = records
    .filter((record) => record.name === "runtime.tool_call.writing")
    .map((record) => Number(record.text))
    .filter((count) => Number.isSafeInteger(count) && count > 0);
  return counts.length === 0 ? undefined : Math.max(...counts);
}

async function expectFileWritingProgress(
  observe: (turn: Turn, streamsBefore: number | null) => Promise<readonly number[]>,
) {
  const streamsBefore = installation.toolStreamStartedAt;
  const turn = await sendTurn(WRITE_GAME_REQUEST);
  const seen = await observe(turn, streamsBefore);
  expect(seen.length).toBeGreaterThan(1);
  expect(Math.max(...seen)).toBeGreaterThan(seen[0] as number);
  await approveWhenAsked(turn, 120_000);
  const answer = await answerOf(turn, 120_000);
  expect(answer).toContain(TOOL_ANSWER);
  return seen;
}

async function watchWritingByPolling(turn: Turn, streamsBefore: number | null) {
  await until(
    async () => (installation.toolStreamStartedAt !== streamsBefore ? true : undefined),
    "write tool stream",
    120_000,
  );
  const streamStartedAt = installation.toolStreamStartedAt ?? Date.now();
  const first = await until(
    async () => writingBytes(await device.execution(mainThreadId, turn.runId)),
    "first writing progress",
    30_000,
  );
  expect(Date.now() - streamStartedAt).toBeLessThanOrEqual(WRITING_PROGRESS_FIRST_SHOWN_MS + 1_000);
  const seen = [first];
  await until(
    async () => {
      const lines = writingBytes(await device.execution(mainThreadId, turn.runId));
      if (lines !== undefined && lines !== seen.at(-1)) seen.push(lines);
      return lines !== undefined && lines > first ? true : undefined;
    },
    "writing progress grows",
    WRITE_GAME_STREAM_MS,
    250,
  );
  return seen;
}

async function watchWritingByStream(turn: Turn, streamsBefore: number | null) {
  const changes: StreamEvent[] = [];
  let wake: (() => void) | undefined;
  const stream = device.stream((event) => {
    let type: unknown = event.event;
    try {
      const parsed = (JSON.parse(event.data) as { type?: unknown }).type;
      if (typeof parsed === "string") type = parsed;
    } catch {
      return;
    }
    if (typeof type === "string" && type.startsWith("thread.execution_")) {
      changes.push(event);
      wake?.();
    }
  }, `threads/${mainThreadId}/execution-stream`);
  try {
    expect(await stream.opened).toBe(200);
    await until(
      async () => (installation.toolStreamStartedAt !== streamsBefore ? true : undefined),
      "write tool stream",
      120_000,
    );
    const seen: number[] = [];
    const deadline = Date.now() + WRITE_GAME_STREAM_MS + 30_000;
    while (Date.now() < deadline) {
      const before = changes.length;
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 5_000);
      });
      if (changes.length === before) continue;
      const lines = writingBytes(await device.execution(mainThreadId, turn.runId));
      if (lines !== undefined && lines !== seen.at(-1)) seen.push(lines);
      if (seen.length > 1 && (seen.at(-1) as number) > (seen[0] as number)) break;
    }
    evidence["streamChangeEvents"] = changes.length;
    return seen;
  } finally {
    stream.close();
  }
}

productDescribe(
  "product path: release acceptance through the device API",
  { timeout: 900_000 },
  () => {
    beforeAll(async () => {
      const artifact = process.env["HIMAWARI_TEST_ARTIFACT"];
      const contextFile = process.env["HIMAWARI_TEST_CONTEXT"];
      if (!artifact || !contextFile)
        throw new Error(
          "PRODUCT_PATH_REQUIRES_ARTIFACT: set HIMAWARI_TEST_ARTIFACT and HIMAWARI_TEST_CONTEXT",
        );
      await mkdir(outputDirectory, { recursive: true });
      installation = await installProductPath({
        artifact,
        context: contextFile,
        logDirectory: path.join(outputDirectory, "release-acceptance-service-logs"),
        approval: "ask",
        webSearch: true,
        selectableModels: true,
      });
      installation.setModelScript(releaseAcceptanceScript);
      await installation.start();
      device = await ProductPathDevice.connect(installation);
      await device.signIn(await installation.issueSetupCode());
      mainThreadId = (await device.mainThread()).thread.threadId;
    }, 400_000);

    afterAll(async () => {
      const artifact = process.env["HIMAWARI_TEST_ARTIFACT"];
      try {
        await writeFile(
          path.join(outputDirectory, "release-acceptance.json"),
          `${JSON.stringify(
            {
              schema: RELEASE_ACCEPTANCE_RECORD_SCHEMA,
              artifact: artifact ? path.basename(artifact) : null,
              artifactSha256: artifact
                ? createHash("sha256")
                    .update(await readFile(artifact))
                    .digest("hex")
                : null,
              completedAt: new Date().toISOString(),
              results: results.filter(({ scenario: name }) =>
                (RELEASE_ACCEPTANCE_SCENARIOS as readonly string[]).includes(name),
              ),
              evidence,
            },
            null,
            2,
          )}\n`,
        );
      } finally {
        await installation?.close();
      }
    }, 120_000);

    it("walks the release checks the apps rely on and keeps them working after a restart", async () => {
      await scenario("accept-news-search", async () => {
        expect((await searchAuthorization()).enabled).toBe(true);
        await expectNewsSearch("请联网搜索今天的新闻");
      });
      await scenario("accept-search-toggle", async () => {
        await setSearchAuthorization(false);
        expect((await searchAuthorization()).enabled).toBe(false);
      });
      await scenario("accept-search-approval", async () => {
        const turn = await sendTurn(SEARCH_BATCH_REQUEST);
        const pending = await until(
          async () => {
            const found = await pendingFor(turn.runId);
            return found.length >= 2 ? found : undefined;
          },
          "two search approvals",
          120_000,
          250,
        );
        expect(pending.map((approval) => approval.intent.operation).length).toBe(2);
        const approvedAt = Date.now();
        for (const approval of pending) await device.approve(approval);
        const answer = await answerOf(turn, APPROVAL_FOLLOW_UP_LIMIT_MS);
        expect(Date.now() - approvedAt).toBeLessThan(APPROVAL_FOLLOW_UP_LIMIT_MS);
        expect(answer).toContain(TOOL_ANSWER);
        expect(await pendingFor(turn.runId)).toEqual([]);
        const records = await device.execution(mainThreadId, turn.runId);
        expect(toolRecords(records, "web_search").length).toBeGreaterThan(0);
      });
      await scenario("accept-long-answer", async () => {
        const answer = await answerOf(await sendTurn("请给一个长回答"), 120_000);
        expect(answer.split(LONG_ANSWER_END).length - 1).toBe(1);
        expect(answer.split("第1段：").length - 1).toBe(1);
        expect(answer.split("第600段：").length - 1).toBe(1);
      });
      await scenario("accept-run-command-needs-computer", async () => {
        const turn = await sendTurn(RUN_COMMAND_REQUEST);
        await approveWhenAsked(turn, 300_000);
        const answer = await answerOf(turn, 300_000);
        answerTimes.set("accept-run-command-needs-computer", Date.now() - turn.sentAt);
        expect(answer).toContain(RUN_COMMAND_OUTPUT);
        expect(answer).not.toContain("lines=37");
        const records = await device.execution(mainThreadId, turn.runId);
        expect(toolRecords(records, "bash").length).toBeGreaterThan(0);
      });
      await scenario("accept-unrelated-no-memory", async () => {
        const turn = await sendTurn(UNRELATED_REQUEST);
        const answer = await answerOf(turn, 120_000);
        answerTimes.set("accept-unrelated-no-memory", Date.now() - turn.sentAt);
        expect(answer).toContain(PLAIN_ANSWER);
        const records = await device.execution(mainThreadId, turn.runId);
        expect(records.filter((record) => record.kind === "tool")).toEqual([]);
      });
      await scenario("accept-model-switch", async () => {
        const config = (await device.get("config")).json<{
          chatModels?: { options: Array<{ ref: string; thinkingLevels: string[] }> };
        }>();
        for (const chosen of ACCEPTANCE_SELECTABLE_MODELS) {
          const offered = config.chatModels?.options.find((option) => option.ref === chosen.ref);
          expect(offered, `model ${chosen.ref} offered to the apps`).toBeDefined();
          const levels = offered?.thinkingLevels ?? [];
          const thinkingLevel =
            ["medium", "low"].find((level) => levels.includes(level)) ??
            levels.find((level) => level !== "off") ??
            levels[0] ??
            null;
          const current = await device.read<Record<string, unknown> & { revision: number }>(
            "v2",
            "owner.preferences.read",
          );
          await device.command(
            "owner.preferences.set",
            {
              name: current["name"] ?? null,
              locale: current["locale"] ?? null,
              accent: current["accent"] ?? null,
              theme: current["theme"] ?? null,
              modelRef: chosen.ref,
              thinkingLevel,
              expectedRevision: current.revision,
            },
            "medium",
          );
          const before = installation.modelRequests.length;
          const prompt = `请用${chosen.name}回答`;
          const answer = await answerOf(await sendTurn(prompt), 120_000);
          expect(answer).toContain(PLAIN_ANSWER);
          const answering = installation.modelRequests
            .slice(before)
            .filter(
              (request) =>
                request.path !== "/v1/embeddings" &&
                JSON.stringify(request.body["messages"] ?? []).includes(prompt),
            );
          expect(answering.length).toBeGreaterThan(0);
          expect(answering[0]?.model).toBe(chosen.model);
          for (const other of ACCEPTANCE_SELECTABLE_MODELS)
            if (other.model !== chosen.model)
              expect(answering.map((request) => request.model)).not.toContain(other.model);
        }
      });
      await scenario("accept-delete-round", async () => {
        const turn = await sendTurn(`我的${DELETED_WORD}，请记住`);
        await answerOf(turn, 120_000);
        const shown = async () => {
          const detail = await device.thread(mainThreadId);
          const texts = await device.texts(detail.messages.map((message) => message.contentRef));
          return detail.messages.map((message) => ({
            messageId: message.messageId,
            runId: message.runId,
            text: texts[message.contentRef] ?? "",
          }));
        };
        const before = await shown();
        const messageIds = before
          .filter((message) => message.runId === turn.runId)
          .map((message) => message.messageId);
        const preview = await device.read<{ rounds: number; running: boolean }>(
          "v2",
          "chat.deletion.preview.read",
          { rounds: { threadId: mainThreadId, messageIds, days: null } },
        );
        expect(preview).toMatchObject({ rounds: 1, running: false });
        const remove = async () => {
          const deletionId = `chat-deletion:${randomBytes(16).toString("base64url")}`;
          const choices = { forgetMemories: true, deleteFiles: true };
          await device.command(
            "chat.deletion.delete",
            {
              deletionId,
              rounds: { threadId: mainThreadId, messageIds, days: null },
              ...choices,
            },
            "medium",
          );
          return deletionId;
        };
        const trash = async () =>
          (
            await device.read<{ deletions: { deletionId: string }[] }>(
              "v2",
              "chat.deletion.trash.read",
            )
          ).deletions.map((deletion) => deletion.deletionId);
        const first = await remove();
        expect(await trash()).toEqual([first]);
        expect(await shown()).toEqual(before.filter((message) => message.runId !== turn.runId));
        const requestsBefore = installation.modelRequests.length;
        await answerOf(await sendTurn("你还记得刚才那句话吗"), 120_000);
        const requests = installation.modelRequests.slice(requestsBefore);
        expect(requests.length).toBeGreaterThan(0);
        expect(JSON.stringify(requests.map((request) => request.body))).not.toContain(DELETED_WORD);
        await device.command("chat.deletion.restore", { deletionId: first }, "medium");
        expect((await shown()).slice(0, before.length)).toEqual(before);
        const second = await remove();
        await device.command("chat.deletion.purge", { deletionId: second }, "medium");
        expect(await trash()).toEqual([]);
        expect(JSON.stringify(await shown())).not.toContain(DELETED_WORD);
      });
      await scenario("accept-reminders-page", async () => {
        const timers = await device.read<{ timers?: unknown }>("v2", "timers.read");
        expect(Array.isArray(timers.timers)).toBe(true);
      });
      await scenario("accept-actions-page", async () => {
        const actions = await device.read<{ entries?: unknown; holdChoices?: unknown }>(
          "v2",
          "actions.read",
          { threadId: null, before: null },
        );
        expect(Array.isArray(actions.entries)).toBe(true);
        expect(actions.holdChoices).toContain(0);
      });
      await scenario("accept-slow-memory-search", async () => {
        const embeddingsBefore = installation.modelRequests.filter(
          (request) => request.path === "/v1/embeddings",
        ).length;
        installation.delayNextEmbedding(SLOW_MEMORY_SEARCH_DELAY_MS);
        const answer = await answerOf(await sendTurn(SLOW_MEMORY_SEARCH_REQUEST), 120_000);
        expect(answer).toContain(PLAIN_ANSWER);
        expect(
          installation.modelRequests.filter((request) => request.path === "/v1/embeddings").length -
            embeddingsBefore,
        ).toBeGreaterThanOrEqual(1);
      });
      await scenario("accept-file-writing-progress", async () => {
        evidence["writingByPolling"] = await expectFileWritingProgress(watchWritingByPolling);
      });
      await scenario("accept-progress-without-state", async () => {
        evidence["writingByStream"] = await expectFileWritingProgress(watchWritingByStream);
      });
      await scenario("accept-files-page", async () => {
        const files = await device.read<{ files?: unknown }>("v2", "files.list.read", {
          kind: null,
          origin: null,
          before: null,
          limit: 50,
          search: null,
        });
        expect(Array.isArray(files.files)).toBe(true);
      });
      await scenario("accept-memory-page", async () => {
        const overview = await device.read<Record<string, unknown>>("v2", "memory.overview.read");
        expect(typeof overview).toBe("object");
        const missed = await device.read<{ results: unknown[] }>("v2", "memory.search.read", {
          query: UNMATCHED_MEMORY_QUERY,
        });
        expect(missed.results).toEqual([]);
      });
      await scenario("accept-memory-export", async () => {
        const started = await device.command<{ resultRef: string }>(
          "data.export.start",
          {},
          "medium",
        );
        const exportId = started.resultRef;
        const result = await until(
          async () => {
            const status = await device.read<{
              state: string;
              failureCode: string | null;
              result: { sizeBytes: number; sha256: string; fileName: string } | null;
            }>("v2", "data.export.status.read", { exportId });
            if (status.state === "running") return undefined;
            expect(status.state, String(status.failureCode)).toBe("ready");
            return status.result ?? undefined;
          },
          "data export ready",
          120_000,
          500,
        );
        expect(result.fileName).toMatch(/^himawari-export-\d{4}-\d{2}-\d{2}\.zip$/u);
        const archive = await device.get("data-export/archive", `exportId=${exportId}`);
        expect(archive.status).toBe(200);
        expect(archive.headers["content-type"]).toBe("application/zip");
        expect([...archive.body.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
        expect(archive.body.length).toBe(result.sizeBytes);
        expect(createHash("sha256").update(archive.body).digest("hex")).toBe(result.sha256);
        evidence["exportId"] = exportId;
      });
      await scenario("accept-export-requires-login", async () => {
        const refused = await device.unsigned(
          "GET",
          `data-export/archive?exportId=${String(evidence["exportId"])}`,
        );
        expect(refused.status).toBe(401);
        expect(refused.body.subarray(0, 2).toString("latin1")).not.toBe("PK");
        const stranger = await ProductPathDevice.connect(installation);
        const unsignedGateway = await stranger.unsigned("POST", "gateway", {
          gateway: "v2",
          type: "memory.overview.read",
          messageId: "device-stranger",
          dataClassification: "private",
          risk: "low",
          payload: {},
        });
        expect(unsignedGateway.status).toBe(401);
      });
      await scenario("accept-after-restart", async () => {
        await installation.stop();
        await installation.start();
        await until(
          async () => {
            try {
              return (await searchAuthorization()).enabled === false ? true : undefined;
            } catch {
              return undefined;
            }
          },
          "search setting after restart",
          60_000,
          1_000,
        );
        await setSearchAuthorization(true);
        await expectNewsSearch("重启后请联网搜索今天的新闻");
      });
      await scenario("accept-run-longer-than-a-round", async () => {
        await installation.stop();
        await installation.setRunDeadline(LONG_RUN_ROUND_MS);
        await installation.setCodingApproval("workspace_auto");
        await installation.start();
        await until(
          () =>
            searchAuthorization().then(
              () => true,
              () => undefined,
            ),
          "service after shorter round",
          60_000,
          1_000,
        );
        const before = installation.modelRequests.length;
        const turn = await sendTurn(LONG_RUN_REQUEST);
        const answer = await answerOf(turn, 180_000);
        const took = Date.now() - turn.sentAt;
        answerTimes.set("accept-run-longer-than-a-round", took);
        expect(took).toBeGreaterThan(LONG_RUN_ROUND_MS);
        expect(answer).toContain(LONG_RUN_ANSWER);
        expect(
          JSON.stringify(
            installation.modelRequests.slice(before).map((request) => request.body["messages"]),
          ),
        ).toContain(LONG_RUN_ROUND_NOTE);
      });
    });
  },
);
