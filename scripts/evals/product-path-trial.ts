import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import Database from "better-sqlite3";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { ProductPathDevice } from "../../test/fixtures/product-path-device-client.ts";
import { installProductPath } from "../../test/fixtures/product-path-harness.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { type RelayExchange, startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { createEvalBudget, type EvalBudgetExceeded } from "./eval-budget.mjs";
import {
  assertToolsReachedComputer,
  readComputerWorkspace,
  requireEvalComputers,
} from "./eval-computer.ts";
import { type ProjectOutcome, readProjects, unsettledLineEndings } from "./eval-projects.ts";
import { seedResidentTools } from "./resident-tools.ts";
import { settleState } from "./task-tree-score.mjs";

const UPSTREAM = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const MESSAGES_ENDPOINT = "/v1/messages";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const SETTLE_TIMEOUT_MS = Number(process.env["EVAL_SETTLE_MS"] ?? "480000");
const QUIET_MS = 8_000;
const CONTEXT_WINDOW = 1_048_576;
const MAX_TOKENS = 32_768;
const WORKSPACE_FILE_LIMIT = 200;
const WORKSPACE_BYTES_LIMIT = 64 * 1024;

export const PRODUCT_PATH_UPSTREAM = UPSTREAM;

function modelCost(): typeof OPENCODE_GO_COST {
  const raw = process.env["EVAL_MODEL_COST"];
  if (raw === undefined || raw.trim() === "") return OPENCODE_GO_COST;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const field = (name: keyof typeof OPENCODE_GO_COST) => {
    const value = parsed[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`EVAL_MODEL_COST_INVALID ${name}`);
    return value;
  };
  return Object.freeze({
    input: field("input"),
    output: field("output"),
    cacheRead: field("cacheRead"),
    cacheWrite: field("cacheWrite"),
  });
}

export const PRODUCT_PATH_MODEL = Object.freeze({
  model: process.env["EVAL_MODEL"]?.trim() || OPENCODE_GO_MODEL,
  cost: modelCost(),
  messagesEndpoint: process.env["EVAL_MODEL_API"] === "anthropic-messages",
});

export interface Turn {
  readonly afterOpened?: number;
  readonly afterToolCalls?: number;
  readonly afterSeconds?: number;
  readonly say: string;
}

export interface Interjection {
  readonly say: string;
  readonly sentAt: number;
}

export interface TrialInput {
  readonly id: string;
  readonly trial: number;
  readonly message: string;
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly turns: readonly Turn[];
  readonly residentTools?: readonly string[];
  readonly approves?: readonly string[];
  readonly settleMs?: number;
  readonly inspect?: (made: MadeProjects) => Promise<unknown>;
}

export interface MadeProjects {
  readonly ownerId: string;
  readonly computers: UserComputerClient;
  readonly projects: readonly ProjectOutcome[];
}

export interface TurnMeasure {
  readonly sentAt: number;
  readonly calmAt: number;
  readonly ledgerUsd: number;
  readonly mainInputTokens: number;
}

export type Ending = "quiet" | "waiting_owner" | "timeout";

export interface TrialOutcome {
  readonly ending: Ending;
  readonly turnsSent: number;
  readonly lateTurns: readonly string[];
  readonly interjections: readonly Interjection[];
  readonly answers: readonly string[];
  readonly summary: unknown;
  readonly toolCalls: number;
  readonly ledgerUsd: number;
  readonly toolSteps: readonly {
    readonly runId: string;
    readonly name: string;
    readonly phase: string;
    readonly input: string;
    readonly output: string;
  }[];
  readonly workspace: Readonly<Record<string, string>>;
  readonly approvalsPending: readonly string[];
  readonly measures: readonly TurnMeasure[];
  readonly modelCalls: readonly RelayExchange[];
  readonly runs: readonly {
    readonly runId: string;
    readonly threadId: string;
    readonly status: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }[];
  readonly approvalsGiven: readonly string[];
  readonly projects: readonly ProjectOutcome[];
  readonly inspected: unknown;
}

const FINISHED_RUNS = ["completed", "failed", "cancelled"];
const SETTLED_INBOX = ["done", "failed"];

function busy(databasePath: string): {
  runs: number;
  awaitingApproval: number;
  inbox: number;
  lineEndings: number;
  subthreads: number;
  toolCalls: number;
  ledgerMicros: number;
} {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const count = (sql: string, values: readonly string[]) =>
      (database.prepare(sql).get(...values) as { n: number }).n;
    return {
      runs: count(
        `SELECT count(*) AS n FROM runs WHERE status NOT IN (${FINISHED_RUNS.map(() => "?").join(", ")})`,
        FINISHED_RUNS,
      ),
      awaitingApproval: count("SELECT count(*) AS n FROM runs WHERE status = ?", [
        "awaiting_approval",
      ]),
      inbox: count(
        `SELECT count(*) AS n FROM inbox_events WHERE status NOT IN (${SETTLED_INBOX.map(() => "?").join(", ")})`,
        SETTLED_INBOX,
      ),
      lineEndings: unsettledLineEndings(database),
      subthreads: count("SELECT count(*) AS n FROM subthreads", []),
      toolCalls: count("SELECT count(*) AS n FROM trace_events WHERE event_type = ?", [
        "runtime.tool_intent",
      ]),
      ledgerMicros: count(
        "SELECT coalesce(sum(coalesce(actual_cost_micros, estimated_cost_micros)), 0) AS n FROM model_budget_allocations WHERE status IN (?, ?)",
        ["settled", "unknown"],
      ),
    };
  } finally {
    database.close();
  }
}

async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs = 1_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return check();
}

function mainInputTokens(databasePath: string, mainThreadId: string): number {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const row = database
      .prepare(
        `SELECT u.input_tokens AS tokens FROM model_usage_observations u
         JOIN runs r ON r.id = u.run_id
         WHERE r.thread_id = ? AND u.source = 'agent-stream'
         ORDER BY u.occurred_at DESC LIMIT 1`,
      )
      .get(mainThreadId) as { tokens: number } | undefined;
    return row?.tokens ?? 0;
  } finally {
    database.close();
  }
}

function runTimes(databasePath: string): TrialOutcome["runs"] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return database
      .prepare(
        `SELECT id AS runId, thread_id AS threadId, status, created_at AS createdAt,
          updated_at AS updatedAt FROM runs ORDER BY created_at`,
      )
      .all() as TrialOutcome["runs"][number][];
  } finally {
    database.close();
  }
}

async function settle(
  databasePath: string,
  timeoutMs: number,
  answerApprovals: () => Promise<boolean>,
): Promise<{ readonly ending: Ending; readonly calmAt: number }> {
  let calm: { state: Exclude<Ending, "timeout">; since: number } | null = null;
  const done = await until(async () => {
    if (await answerApprovals()) {
      calm = null;
      return false;
    }
    const counts = busy(databasePath);
    const state = settleState({
      unfinishedRuns: counts.runs,
      awaitingApprovalRuns: counts.awaitingApproval,
      pendingInbox: counts.inbox + counts.lineEndings,
    });
    if (state === "busy") {
      calm = null;
      return false;
    }
    if (calm?.state !== state) calm = { state, since: Date.now() };
    return Date.now() - calm.since >= QUIET_MS;
  }, timeoutMs);
  const last = calm as { state: Exclude<Ending, "timeout">; since: number } | null;
  return done && last
    ? { ending: last.state, calmAt: last.since }
    : { ending: "timeout", calmAt: Date.now() };
}

function pendingApprovals(databasePath: string): string[] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return (
      database
        .prepare("SELECT record_json FROM approval_requests WHERE status = ? ORDER BY requested_at")
        .all("pending") as { record_json: string }[]
    ).map(({ record_json }) => {
      const record = JSON.parse(record_json) as {
        intentSnapshot?: { capabilityRef?: string };
        display?: { askedBecause?: { kind?: string; ruleId?: string } };
      };
      const because = record.display?.askedBecause;
      return `${record.intentSnapshot?.capabilityRef ?? "未知工具"}（${because?.ruleId ?? because?.kind ?? "没写原因"}）`;
    });
  } finally {
    database.close();
  }
}

function readWorkspace(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (Object.keys(files).length >= WORKSPACE_FILE_LIMIT) return;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        entry.isFile() &&
        entry.name !== ".env" &&
        statSync(full).size <= WORKSPACE_BYTES_LIMIT
      )
        files[path.relative(root, full).split(path.sep).join("/")] = readFileSync(full, "utf8");
    }
  };
  walk(root);
  return files;
}

export function spentUsd(summary: unknown): number {
  const spend = (summary as { spend?: Record<string, { costMicros?: number }> } | undefined)?.spend;
  if (!spend) return 0;
  return Object.values(spend).reduce((sum, part) => sum + (part.costMicros ?? 0), 0) / 1_000_000;
}

export interface ProductPathBench {
  readonly offeredTools: ReadonlySet<string>;
  readonly relayBaseUrl: string;
  readonly overBudget: EvalBudgetExceeded | undefined;
  readonly spentUsd: number;
  run(input: TrialInput): Promise<TrialOutcome>;
  close(): Promise<void>;
}

export async function openProductPathBench(build: {
  readonly artifact: string;
  readonly context: string;
  readonly capUsd: number;
  readonly projectModelSocketPath?: string;
}): Promise<ProductPathBench> {
  const computers = new UserComputerClient(requireEvalComputers());
  const budget = createEvalBudget({ capUsd: build.capUsd, price: PRODUCT_PATH_MODEL.cost });
  const dispatcher =
    process.env["HTTPS_PROXY"] || process.env["https_proxy"] ? new EnvHttpProxyAgent() : undefined;
  const offeredTools = new Set<string>();
  const requestRoot = process.env["EVAL_REQUEST_DIR"]?.trim() || null;
  let requestDirectory: string | null = null;
  let requestCount = 0;
  let modelCalls: RelayExchange[] = [];
  const relay = await startModelRelay({
    upstream: UPSTREAM,
    apiKey: API_KEY,
    budget,
    defaultMaxOutputTokens: MAX_TOKENS,
    fetch: (url, init) =>
      proxiedFetch(url, { ...(init as never), ...(dispatcher ? { dispatcher } : {}) }) as never,
    observe: (bytes) => {
      if (requestDirectory) {
        requestCount += 1;
        writeFileSync(
          path.join(requestDirectory, `${String(requestCount).padStart(3, "0")}.json`),
          bytes,
        );
      }
      const body = JSON.parse(bytes.toString("utf8")) as {
        tools?: { function?: { name?: string } }[];
      };
      for (const tool of body.tools ?? [])
        if (tool.function?.name) offeredTools.add(tool.function.name);
    },
    answered: (exchange) => {
      modelCalls.push(exchange);
    },
    catalog: {
      object: "list",
      data: [
        {
          id: PRODUCT_PATH_MODEL.model,
          object: "model",
          type: "model",
          display_name: PRODUCT_PATH_MODEL.model,
          magpie_label: PRODUCT_PATH_MODEL.model,
          ...(PRODUCT_PATH_MODEL.messagesEndpoint ? { native_endpoints: [MESSAGES_ENDPOINT] } : {}),
          context_window: CONTEXT_WINDOW,
          context_length: CONTEXT_WINDOW,
          max_input_tokens: CONTEXT_WINDOW,
          max_output_tokens: MAX_TOKENS,
          modalities: { input: ["text"], output: ["text"] },
          reasoning: false,
          tool_call: true,
        },
      ],
    },
  });
  const scratch = mkdtempSync(path.join(tmpdir(), "product-path-eval-"));
  const keyFile = path.join(scratch, "magpie-key");
  writeFileSync(keyFile, API_KEY, { mode: 0o600 });

  async function run(input: TrialInput): Promise<TrialOutcome> {
    requestCount = 0;
    modelCalls = [];
    requestDirectory = requestRoot
      ? path.join(requestRoot, `${input.id.replace(/\W/gu, "-")}-${input.trial}`)
      : null;
    if (requestDirectory) mkdirSync(requestDirectory, { recursive: true });
    const installation = await installProductPath({
      artifact: build.artifact,
      context: build.context,
      logDirectory: path.join(
        process.env["EVAL_LOG_DIR"] ?? scratch,
        `${input.id.replace(/\W/gu, "-")}-${input.trial}`,
      ),
      approval: "workspace_auto",
      webSearch: true,
      realMagpie: {
        url: relay.baseUrl,
        keyFile,
        model: {
          model: PRODUCT_PATH_MODEL.model,
          contextWindow: CONTEXT_WINDOW,
          maxTokens: MAX_TOKENS,
          cost: { ...PRODUCT_PATH_MODEL.cost },
        },
      },
      userComputers: {
        socketPath: requireEvalComputers(),
        ...(build.projectModelSocketPath
          ? { projectModelSocketPath: build.projectModelSocketPath }
          : {}),
      },
    });
    let summary: unknown;
    let ending: Ending = "timeout";
    let turnsSent = 0;
    const lateTurns: string[] = [];
    const interjections: Interjection[] = [];
    let answers: string[] = [];
    let toolCalls = 0;
    let ledgerUsd = 0;
    const toolSteps: TrialOutcome["toolSteps"][number][] = [];
    let workspace: Record<string, string> = {};
    let approvalsPending: string[] = [];
    let runs: TrialOutcome["runs"] = [];
    const measures: TurnMeasure[] = [];
    const approvalsGiven: string[] = [];
    let projects: readonly ProjectOutcome[] = [];
    let inspected: unknown = null;
    const settleMs = input.settleMs ?? SETTLE_TIMEOUT_MS;
    try {
      for (const file of input.files ?? []) {
        const target = path.join(installation.workspace, file.path);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, file.content);
      }
      if (input.residentTools)
        seedResidentTools(installation.databasePath, input.residentTools, new Date());
      await installation.start();
      const device = await ProductPathDevice.connect(installation);
      await device.signIn(await installation.issueSetupCode());
      const main = (await device.mainThread()).thread.threadId;
      const answerApprovals = async () => {
        if (!input.approves || pendingApprovals(installation.databasePath).length === 0)
          return false;
        const wanted = (await device.approvals()).filter(({ intent }) =>
          input.approves?.includes(intent.capabilityRef),
        );
        for (const approval of wanted) {
          await device.approve(approval);
          approvalsGiven.push(
            [approval.display?.displayTitle, approval.display?.bodyPreview]
              .filter((part) => part)
              .join("\n"),
          );
        }
        return wanted.length > 0;
      };
      let sentAt = Date.now();
      const settleTurn = async () => {
        const settled = await settle(installation.databasePath, settleMs, answerApprovals);
        measures.push({
          sentAt,
          calmAt: settled.calmAt,
          ledgerUsd: busy(installation.databasePath).ledgerMicros / 1_000_000,
          mainInputTokens: mainInputTokens(installation.databasePath, main),
        });
        return settled.ending;
      };
      const { runIdsBefore } = await device.send(main, input.message);
      let mainRunId: string | undefined;
      for (let attempt = 0; attempt < 120 && !mainRunId; attempt += 1) {
        mainRunId = (await device.thread(main)).runs.find(
          (run) => !runIdsBefore.has(run.runId),
        )?.runId;
        if (!mainRunId) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!mainRunId) throw new Error(`PRODUCT_PATH_EVAL_NO_RUN ${input.id}`);
      for (const turn of input.turns) {
        const { afterOpened, afterToolCalls, afterSeconds } = turn;
        if (afterSeconds !== undefined) {
          const wait = Math.max(0, sentAt + afterSeconds * 1_000 - Date.now());
          await new Promise((resolve) => setTimeout(resolve, wait));
          const counts = busy(installation.databasePath);
          if (counts.runs === 0 && counts.inbox === 0)
            lateTurns.push(
              `第 ${turnsSent + 1} 句本该在第 ${afterSeconds} 秒插话，但那时已经做完了，做完才发`,
            );
          interjections.push({ say: turn.say, sentAt: Date.now() });
          await device.send(main, turn.say);
          turnsSent += 1;
          continue;
        }
        const ready =
          afterOpened !== undefined
            ? await until(
                () => busy(installation.databasePath).subthreads >= afterOpened,
                settleMs,
                250,
              )
            : afterToolCalls !== undefined
              ? await until(
                  () => {
                    const counts = busy(installation.databasePath);
                    if (counts.toolCalls >= afterToolCalls) return true;
                    if (counts.runs > 0 || counts.inbox > 0) return false;
                    lateTurns.push(
                      `第 ${turnsSent + 1} 句本该在第 ${afterToolCalls} 次工具调用后插话，但只调了 ${counts.toolCalls} 次就做完了，做完才发`,
                    );
                    return true;
                  },
                  settleMs,
                  250,
                )
              : (await settleTurn()) !== "timeout";
        if (!ready) break;
        sentAt = Date.now();
        await device.send(main, turn.say);
        turnsSent += 1;
      }
      ending = await settleTurn();
      runs = runTimes(installation.databasePath);
      const replies = (await device.thread(main)).messages.filter(
        (message) => message.role === "agent",
      );
      const texts = await device.texts(replies.map((message) => message.contentRef));
      answers = replies.map((message) => texts[message.contentRef] ?? "");
      for (const run of (await device.thread(main)).runs)
        for (const record of await device.execution(main, run.runId))
          if (record.kind === "tool")
            toolSteps.push({
              runId: run.runId,
              name: record.name,
              phase: record.phase,
              input: record.input.slice(0, 400),
              output: record.output.slice(0, 600),
            });
      const finalCounts = busy(installation.databasePath);
      toolCalls = finalCounts.toolCalls;
      ledgerUsd = finalCounts.ledgerMicros / 1_000_000;
      assertToolsReachedComputer(toolSteps);
      workspace =
        (await readComputerWorkspace(computers, installation.ownerId, {
          files: WORKSPACE_FILE_LIMIT,
          bytes: WORKSPACE_BYTES_LIMIT,
        })) ?? readWorkspace(installation.workspace);
      approvalsPending = pendingApprovals(installation.databasePath);
      projects = readProjects(installation.databasePath);
      inspected =
        (await input.inspect?.({ ownerId: installation.ownerId, computers, projects })) ?? null;
      await installation.stop();
      summary = await installation.taskTreeSummary(mainRunId);
    } finally {
      for (const { id } of projects)
        await computers.closeProject({ ownerId: installation.ownerId, project: id });
      await installation.close();
    }
    return {
      ending,
      turnsSent,
      lateTurns,
      interjections,
      answers,
      summary,
      toolCalls,
      ledgerUsd,
      toolSteps,
      workspace,
      approvalsPending,
      measures,
      modelCalls,
      runs,
      approvalsGiven,
      projects,
      inspected,
    };
  }

  return {
    offeredTools,
    relayBaseUrl: relay.baseUrl,
    get overBudget() {
      return relay.refusedOverBudget;
    },
    get spentUsd() {
      return budget.spentUsd;
    },
    run,
    close: async () => {
      await relay.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
