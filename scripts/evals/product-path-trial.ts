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
import { getCurrentTest } from "vitest/suite";
import { ProductPathDevice } from "../../test/fixtures/product-path-device-client.ts";
import {
  type ExamGithub,
  installProductPath,
  type ProductPathInstallation,
} from "../../test/fixtures/product-path-harness.ts";
import {
  assertToolLoading,
  requestToolNames,
  seedToolUsage,
  type ToolLoadingSeen,
  ToolLoadingWatch,
  toolLoadingFrom,
  toolUsageFor,
} from "../../test/fixtures/tool-loading.ts";
import { type RelayExchange, startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { EffortWatch } from "./effort-sent.ts";
import { createEvalBudget, type EvalBudgetExceeded } from "./eval-budget.mjs";
import {
  assertToolsReachedComputer,
  closeProjectComputers,
  readComputerWorkspace,
  requireEvalComputers,
} from "./eval-computer.ts";
import { API_KEY, EVAL_MODEL, EVAL_UPSTREAM } from "./eval-model.ts";
import {
  type ProjectOutcome,
  readProjects,
  refuseToOutlastTheTest,
  unsettledLineEndings,
} from "./eval-projects.ts";
import type { OwnerAnswer, OwnerAtHand } from "./owner-at-hand.ts";
import { type OwnerAnswers, OwnerWhoAnswers } from "./owner-who-answers.ts";
import { type ToolUse, toolUsesIn } from "./project-talk-score.mjs";
import { sayWhenReady } from "./say-when-ready.ts";
import { settleState } from "./task-tree-score.mjs";

const MESSAGES_ENDPOINT = "/v1/messages";
const SETTLE_TIMEOUT_MS = Number(process.env["EVAL_SETTLE_MS"] ?? "480000");
const QUIET_MS = 8_000;
const OWNER_LOOKS_EVERY_MS = 1_000;
const WORKSPACE_FILE_LIMIT = 200;
const WORKSPACE_BYTES_LIMIT = 64 * 1024;

export const PRODUCT_PATH_UPSTREAM = EVAL_UPSTREAM;

export const PRODUCT_PATH_MODEL = Object.freeze({
  ...EVAL_MODEL,
  effort: process.env["EVAL_EFFORT"]?.trim() || null,
});

const { effort: EFFORT, contextWindow: CONTEXT_WINDOW, maxTokens: MAX_TOKENS } = PRODUCT_PATH_MODEL;

export interface Turn {
  readonly afterOpened?: number;
  readonly afterToolCalls?: number;
  readonly afterSeconds?: number;
  readonly readyWhen?: () => boolean;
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
  readonly files?: readonly { readonly path: string; readonly content: string }[] | undefined;
  readonly turns: readonly Turn[];
  readonly approves?: readonly string[];
  readonly answers?: OwnerAnswers;
  readonly onAnswer?: (say: string) => void;
  readonly settleMs?: number;
  readonly endsAt?: number;
  readonly disturb?: (service: Pick<ProductPathInstallation, "start" | "stop">) => Promise<void>;
  readonly stopWhen?: (
    progress: Pick<TrialOutcome, "interjections" | "modelCalls"> & {
      readonly databasePath: string;
      readonly sentAt: number;
    },
  ) => boolean;
  readonly inspect?: (made: MadeProjects) => Promise<unknown>;
  readonly ownerAtHand?: OwnerAtHand;
  readonly installed?: (
    door: Pick<
      ProductPathInstallation,
      "origin" | "frontPort" | "certificateAuthority" | "databasePath"
    >,
  ) => void;
  readonly stillWaiting?: (databasePath: string) => boolean;
}

export interface SkillsOutcome {
  readonly saved: readonly { readonly name: string; readonly source: string }[];
  readonly trials: readonly {
    readonly name: string;
    readonly source: string;
    readonly state: string;
    readonly attemptsUsd: number;
  }[];
}

export interface MadeProjects {
  readonly ownerId: string;
  readonly computers: UserComputerClient;
  readonly projects: readonly ProjectOutcome[];
  readonly databasePath: string;
}

export interface TurnMeasure {
  readonly sentAt: number;
  readonly calmAt: number;
  readonly receiptsUsd: number;
  readonly mainInputTokens: number;
}

export type Ending = "quiet" | "waiting_owner" | "timeout" | "stopped";

export interface TrialOutcome {
  readonly ending: Ending;
  readonly turnsSent: number;
  readonly lateTurns: readonly string[];
  readonly interjections: readonly Interjection[];
  readonly answers: readonly string[];
  readonly answered: readonly Interjection[];
  readonly summary: unknown;
  readonly toolCalls: number;
  readonly receiptsUsd: number;
  readonly toolSteps: readonly {
    readonly runId: string;
    readonly itemId: string;
    readonly name: string;
    readonly phase: string;
    readonly input: string;
    readonly output: string;
  }[];
  readonly workspace: Readonly<Record<string, string>>;
  readonly approvalsPending: readonly string[];
  readonly measures: readonly TurnMeasure[];
  readonly modelCalls: readonly RelayExchange[];
  readonly toolUses: readonly ToolUse[];
  readonly effortsSent: Readonly<Record<string, number>>;
  readonly runs: readonly {
    readonly runId: string;
    readonly threadId: string;
    readonly status: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  }[];
  readonly toolLoading: ToolLoadingSeen;
  readonly approvalsGiven: readonly string[];
  readonly projects: readonly ProjectOutcome[];
  readonly inspected: unknown;
  readonly asked: readonly OwnerAnswer[];
  readonly skills: SkillsOutcome;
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
  skillTrials: number;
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
      skillTrials: count("SELECT count(*) AS n FROM skill_trials WHERE state = ?", ["running"]),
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
  ownerAnswers = false,
  stopNow: () => boolean = () => false,
  stillWaiting: (databasePath: string) => boolean = () => false,
  disturb: () => Promise<void> = async () => undefined,
): Promise<{ readonly ending: Ending; readonly calmAt: number }> {
  let calm: { state: Exclude<Ending, "timeout">; since: number } | null = null;
  const done = await until(async () => {
    await disturb();
    if (stopNow()) {
      calm = { state: "stopped", since: Date.now() };
      return true;
    }
    if (await answerApprovals()) {
      calm = null;
      return false;
    }
    const counts = busy(databasePath);
    const state: ReturnType<typeof settleState> = settleState({
      unfinishedRuns: counts.runs,
      awaitingApprovalRuns: counts.awaitingApproval,
      pendingInbox: counts.inbox + counts.lineEndings + counts.skillTrials,
    });
    if (
      state === "busy" ||
      stillWaiting(databasePath) ||
      (ownerAnswers && state === "waiting_owner")
    ) {
      calm = null;
      return false;
    }
    const steady: { state: Exclude<Ending, "timeout">; since: number } =
      calm?.state === state ? calm : { state, since: Date.now() };
    calm = steady;
    return Date.now() - steady.since >= QUIET_MS;
  }, timeoutMs);
  const last = calm as { state: Exclude<Ending, "timeout">; since: number } | null;
  return done && last
    ? { ending: last.state, calmAt: last.since }
    : { ending: "timeout", calmAt: Date.now() };
}

function attend(
  device: ProductPathDevice,
  threadId: string,
  ownerAtHand: OwnerAtHand,
  asked: OwnerAnswer[],
): { stop(): Promise<void> } {
  const seen = new Set<string>();
  let present = true;
  const watching = (async () => {
    while (present) {
      for (const approval of await device.approvals()) {
        if (seen.has(approval.approvalRequestId)) continue;
        seen.add(approval.approvalRequestId);
        asked.push(await ownerAtHand(device, threadId, approval));
      }
      await new Promise((resolve) => setTimeout(resolve, OWNER_LOOKS_EVERY_MS));
    }
  })();
  watching.catch(() => undefined);
  return {
    stop: () => {
      present = false;
      return watching;
    },
  };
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

function skillsOutcome(databasePath: string): SkillsOutcome {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    return {
      saved: database
        .prepare(
          `SELECT s.name, v.source FROM owner_skills s
             JOIN owner_skill_versions v ON v.skill_id = s.id AND v.version = s.current_version
            ORDER BY s.name`,
        )
        .all() as SkillsOutcome["saved"][number][],
      trials: (
        database
          .prepare(
            `SELECT t.name, t.source, t.state,
                    coalesce((SELECT sum(g.spent_micros) FROM skill_trial_grades g
                      WHERE g.trial_id = t.id), 0) AS spent
               FROM skill_trials t ORDER BY t.created_at, t.id`,
          )
          .all() as { name: string; source: string; state: string; spent: number }[]
      ).map(({ spent, ...trial }) => ({ ...trial, attemptsUsd: spent / 1_000_000 })),
    };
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

async function chooseEffort(device: ProductPathDevice, effort: string): Promise<void> {
  const { chatModels } = (await device.get("config")).json<{
    chatModels?: { defaultRef: string; options: { ref: string; thinkingLevels: string[] }[] };
  }>();
  const main = chatModels?.options.find((option) => option.ref === chatModels.defaultRef);
  if (!main?.thinkingLevels.includes(effort))
    throw new Error(`EVAL_EFFORT_NOT_OFFERED ${effort} ${main?.thinkingLevels.join(",")}`);
  await device.chooseModel(main.ref, effort);
}

export async function openProductPathBench(build: {
  readonly artifact: string;
  readonly context: string;
  readonly capUsd: number;
  readonly projectModelSocketPath?: string;
  readonly browser?: Readonly<Record<string, unknown>>;
  readonly projectsGithub?: ExamGithub;
  readonly modelOutage?: () => Response | undefined;
}): Promise<ProductPathBench> {
  const computers = new UserComputerClient(requireEvalComputers());
  const budget = createEvalBudget({ capUsd: build.capUsd, price: PRODUCT_PATH_MODEL.cost });
  const dispatcher =
    process.env["HTTPS_PROXY"] || process.env["https_proxy"] ? new EnvHttpProxyAgent() : undefined;
  const loading = toolLoadingFrom(process.env["EVAL_TOOL_LOADING"]);
  const offeredTools = new Set<string>();
  let loadingWatch = new ToolLoadingWatch();
  const requestRoot = process.env["EVAL_REQUEST_DIR"]?.trim() || null;
  let requestDirectory: string | null = null;
  let requestCount = 0;
  const reasoningLevels = EFFORT ? PRODUCT_PATH_MODEL.thinkingLevels : [];
  let modelCalls: RelayExchange[] = [];
  let toolUses = new Map<string, ToolUse>();
  let effortWatch = new EffortWatch();
  let owner: OwnerWhoAnswers | undefined;
  const relay = await startModelRelay({
    upstream: EVAL_UPSTREAM,
    apiKey: API_KEY,
    budget,
    defaultMaxOutputTokens: MAX_TOKENS,
    fetch: async (url, init) =>
      build.modelOutage?.() ??
      (proxiedFetch(url, { ...(init as object), ...(dispatcher ? { dispatcher } : {}) }) as never),
    observe: (bytes) => {
      if (requestDirectory) {
        requestCount += 1;
        writeFileSync(
          path.join(requestDirectory, `${String(requestCount).padStart(3, "0")}.json`),
          bytes,
        );
      }
      loadingWatch.observe(bytes);
      const request = JSON.parse(bytes.toString("utf8"));
      effortWatch.observe(request);
      for (const name of requestToolNames(request)) offeredTools.add(name);
      for (const use of toolUsesIn(request)) toolUses.set(use.id, use);
      owner?.hears(request);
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
          reasoning: reasoningLevels.length > 0,
          reasoning_levels: reasoningLevels,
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
    toolUses = new Map();
    owner = input.answers && new OwnerWhoAnswers(input.answers);
    const answered: Interjection[] = [];
    effortWatch = new EffortWatch();
    const spentBeforeUsd = budget.spentUsd;
    loadingWatch = new ToolLoadingWatch();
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
      ...(build.browser ? { browser: build.browser } : {}),
      ...(build.projectsGithub ? { projectsGithub: build.projectsGithub } : {}),
    });
    let summary: unknown;
    let ending: Ending = "timeout";
    let turnsSent = 0;
    const lateTurns: string[] = [];
    const interjections: Interjection[] = [];
    let answers: string[] = [];
    let toolCalls = 0;
    const toolSteps: TrialOutcome["toolSteps"][number][] = [];
    let workspace: Record<string, string> = {};
    let approvalsPending: string[] = [];
    let skills: SkillsOutcome = { saved: [], trials: [] };
    let runs: TrialOutcome["runs"] = [];
    const measures: TurnMeasure[] = [];
    const approvalsGiven: string[] = [];
    let projects: readonly ProjectOutcome[] = [];
    let inspected: unknown = null;
    const settleMs = input.settleMs ?? SETTLE_TIMEOUT_MS;
    refuseToOutlastTheTest(settleMs, getCurrentTest()?.timeout);
    const asked: OwnerAnswer[] = [];
    let attending: ReturnType<typeof attend> | null = null;
    try {
      for (const file of input.files ?? []) {
        const target = path.join(installation.workspace, file.path);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, file.content);
      }
      const usageDatabase = new Database(installation.databasePath, { fileMustExist: true });
      try {
        seedToolUsage(
          usageDatabase,
          installation,
          toolUsageFor(loading),
          new Date(Date.now() - 86_400_000).toISOString(),
        );
      } finally {
        usageDatabase.close();
      }
      await installation.start();
      input.installed?.(installation);
      const device = await ProductPathDevice.connect(installation);
      await device.signIn(await installation.issueSetupCode());
      if (EFFORT) await chooseEffort(device, EFFORT);
      const main = (await device.mainThread()).thread.threadId;
      const answerApprovals = async () => {
        if (attending !== null && pendingApprovals(installation.databasePath).length > 0)
          return true;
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
      const stopped = () =>
        input.stopWhen?.({
          interjections,
          modelCalls,
          databasePath: installation.databasePath,
          sentAt,
        }) ?? false;
      const answerAsks = async () => {
        const say = owner?.next();
        if (say === undefined) return false;
        answered.push({ say, sentAt: Date.now() });
        await device.send(main, say);
        input.onAnswer?.(say);
        return true;
      };
      const settleTurn = async (readyWhen?: () => boolean) => {
        const settled = await settle(
          installation.databasePath,
          Math.min(settleMs, Math.max(0, (input.endsAt ?? Number.POSITIVE_INFINITY) - Date.now())),
          async () => (await answerApprovals()) || (await answerAsks()),
          attending !== null,
          () => readyWhen?.() || stopped(),
          input.stillWaiting,
          () => input.disturb?.(installation) ?? Promise.resolve(),
        );
        measures.push({
          sentAt,
          calmAt: settled.calmAt,
          receiptsUsd: budget.spentUsd - spentBeforeUsd,
          mainInputTokens: mainInputTokens(installation.databasePath, main),
        });
        return settled.ending;
      };
      const { runIdsBefore } = await device.send(main, input.message);
      if (input.ownerAtHand) attending = attend(device, main, input.ownerAtHand, asked);
      let mainRunId: string | undefined;
      for (let attempt = 0; attempt < 120 && !mainRunId; attempt += 1) {
        mainRunId = (await device.thread(main)).runs.find(
          (run) => !runIdsBefore.has(run.runId),
        )?.runId;
        if (!mainRunId) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!mainRunId) throw new Error(`PRODUCT_PATH_EVAL_NO_RUN ${input.id}`);
      for (const turn of input.turns) {
        const { afterOpened, afterToolCalls, afterSeconds, readyWhen } = turn;
        if (readyWhen) {
          const send = async (say: string) => {
            sentAt = Date.now();
            interjections.push({ say, sentAt });
            await device.send(main, say);
            turnsSent += 1;
          };
          if (await sayWhenReady(turn, { settle: settleTurn, stopped, send })) continue;
          break;
        }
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
      await attending?.stop();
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
              itemId: record.itemId,
              name: record.name,
              phase: record.phase,
              input: record.input.slice(0, 400),
              output: record.output.slice(0, 600),
            });
      toolCalls = busy(installation.databasePath).toolCalls;
      assertToolLoading(loading, loadingWatch.seen());
      assertToolsReachedComputer(toolSteps);
      workspace =
        (await readComputerWorkspace(computers, installation.ownerId, {
          files: WORKSPACE_FILE_LIMIT,
          bytes: WORKSPACE_BYTES_LIMIT,
        })) ?? readWorkspace(installation.workspace);
      approvalsPending = pendingApprovals(installation.databasePath);
      projects = readProjects(installation.databasePath);
      inspected =
        (await input.inspect?.({
          ownerId: installation.ownerId,
          computers,
          projects,
          databasePath: installation.databasePath,
        })) ?? null;
      skills = skillsOutcome(installation.databasePath);
      await installation.stop();
      summary = await installation.taskTreeSummary(mainRunId);
    } finally {
      await attending?.stop().catch(() => undefined);
      await closeProjectComputers(
        computers,
        installation.ownerId,
        projects.map(({ id }) => id),
      );
      await installation.close();
    }
    effortWatch.requireSent(EFFORT);
    return {
      ending,
      turnsSent,
      lateTurns,
      interjections,
      answers,
      answered,
      summary,
      toolCalls,
      receiptsUsd: budget.spentUsd - spentBeforeUsd,
      toolSteps,
      workspace,
      approvalsPending,
      measures,
      modelCalls,
      toolUses: [...toolUses.values()],
      effortsSent: effortWatch.seen(),
      runs,
      toolLoading: loadingWatch.seen(),
      approvalsGiven,
      projects,
      inspected,
      asked,
      skills,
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
