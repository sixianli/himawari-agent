import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixedTimeZone, type ModelCostDescriptor, VoiceCredit } from "@himawari-agent/application";
import {
  type DeveloperBlock,
  type DeveloperRow,
  type DeveloperScreen,
  type DeveloperScreenName,
  gatewayV2MessageSchema,
  type RetiredDeveloperScreenName,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import type { EvalRound } from "../../src/developer-screens/eval-rounds.js";
import type { ReleaseHistory } from "../../src/developer-screens/release-history.js";
import {
  contextLimitsOf,
  ProductionDeveloperControl,
  type ProductionDeveloperControlOptions,
} from "../../src/production-developer-control.js";
import { voiceUsageOf } from "../../src/production-voice-calls.js";

const MINUTE = 60_000;
const SECOND = 1_000;

export interface RunSeed {
  readonly at: string;
  readonly source?: "user_message" | "schedule";
  readonly status?: string;
  readonly text?: string;
  readonly firstTextAfterSeconds?: number;
  readonly lastsSeconds?: number;
  readonly startedAfterSeconds?: number;
  readonly waitedFor?: string;
  readonly failure?: string;
  readonly costMicros?: number;
  readonly unconfirmedMicros?: number;
  readonly pricedAs?: { readonly model: string; readonly price: ModelCostDescriptor };
  readonly tools?: readonly {
    readonly tool: string;
    readonly outcome?: string;
    readonly errorCode?: string;
  }[];
  readonly model?: string;
  readonly input?: number;
  readonly cacheRead?: number;
  readonly compacted?: boolean;
  readonly compactedAfterSeconds?: number;
  readonly thread?: string;
  readonly ending?: {
    readonly kind: string;
    readonly succeeded?: number;
    readonly failed?: number;
    readonly waiting?: number;
    readonly wentOn?: number;
    readonly wouldGoOn?: boolean;
    readonly firstGap?: string;
  };
}

export async function developerWorld(now: string) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-developer-scene-"));
  await mkdir(path.join(stateRoot, "releases"));
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  const insert = (table: string, values: Readonly<Record<string, string | number | null>>) => {
    const names = Object.keys(values);
    database
      .prepare(
        `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((name) => `@${name}`).join(", ")})`,
      )
      .run(values);
  };
  let scenes = 0;

  const scene = (
    settings: {
      readonly endingsGoOn?: boolean;
      readonly models?: ProductionDeveloperControlOptions["models"];
      readonly voiceCreditMicros?: number;
    } = {},
  ) => {
    const { voiceCreditMicros, ...options } = settings;
    scenes += 1;
    const owner = `o${scenes}`;
    const agent = `a${scenes}`;
    const scope = { owner_id: owner, agent_id: agent };
    const main = `${owner}-main`;
    const texts = new Map<string, string>();
    const rounds: EvalRound[] = [];
    const history: { -readonly [K in keyof ReleaseHistory]: ReleaseHistory[K] } = {
      commits: [],
      releases: {},
      attempts: [],
    };
    let count = 0;
    const next = (prefix: string) => {
      count += 1;
      return `${owner}-${prefix}-${String(count).padStart(4, "0")}`;
    };
    insert("owners", { id: owner, revision: 0 });
    insert("agents", { id: agent, owner_id: owner, revision: 0 });
    insert("threads", {
      ...scope,
      id: main,
      revision: 0,
      status: "open",
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-01T00:00:00.000Z",
    });
    insert("main_threads", { ...scope, thread_id: main, created_at: "2026-10-01T00:00:00.000Z" });
    const later = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

    const priced = (
      runId: string,
      at: string,
      actual: number | null,
      estimated: number,
      { model, price }: NonNullable<RunSeed["pricedAs"]>,
    ) => {
      const invocation = next("priced");
      insert("model_invocation_identities", {
        ...scope,
        run_id: runId,
        logical_slot: invocation,
        sequence: 1,
        invocation_id: invocation,
        model_ref: "m",
        provider: "magpie",
        model,
        data_classification: "private",
        source: "agent-stream",
        ordinal: 1,
        pricing_input: price.input,
        pricing_output: price.output,
        pricing_cache_read: price.cacheRead,
        pricing_cache_write: price.cacheWrite,
        pricing_fingerprint: "f",
        estimated_cost_micros: estimated,
        budget_account_id: `run:${runId}`,
        budget_operation_key: `model-invocation:${invocation}`,
        authority_lease_id: "lease",
        authority_deployment_id: "deployment",
        authority_epoch: 1,
        authority_fencing_token: 1,
        execution_lease_id: "exec",
        execution_expected_lease_revision: 0,
        execution_authority_lease_id: "lease",
        execution_authority_fencing_token: 1,
        execution_deployment_id: "deployment",
        execution_authority_epoch: 1,
        execution_fencing_token: 1,
        execution_consumer_id: "consumer",
        status: actual === null ? "unknown" : "settled",
        reserved_at: at,
        started_at: at,
        settled_at: actual === null ? null : at,
        observed_at: actual === null ? at : null,
        reason_code: actual === null ? "provider_unresolved" : null,
        actual_cost_micros: actual,
      });
      return `model-invocation:${invocation}`;
    };

    const spend = (
      runId: string,
      at: string,
      actual: number | null,
      estimated: number,
      pricedAs: RunSeed["pricedAs"],
    ) =>
      insert("model_budget_allocations", {
        ...scope,
        account_id: `run:${runId}`,
        operation_key: pricedAs ? priced(runId, at, actual, estimated, pricedAs) : next("spend"),
        model_ref: "m",
        data_classification: "private",
        estimated_cost_micros: estimated,
        actual_cost_micros: actual,
        status: actual === null ? "unknown" : "settled",
        reserved_at: at,
        settled_at: actual === null ? null : at,
        observed_at: actual === null ? at : null,
        reason_code: actual === null ? "provider_unresolved" : null,
      });

    const usage = (
      runId: string,
      at: string,
      purpose: string,
      input: number,
      read: number,
      model = "sonnet",
    ) =>
      insert("model_usage_observations", {
        ...scope,
        run_id: runId,
        invocation_id: next("call"),
        purpose,
        source: "agent-stream",
        provider: "claude",
        model,
        input_tokens: input,
        output_tokens: 10,
        cache_read_tokens: read,
        cache_write_tokens: 0,
        cache_reported: 1,
        occurred_at: at,
      });

    const run = (seed: RunSeed): string => {
      const id = next("run");
      const status = seed.status ?? (seed.failure ? "failed" : "completed");
      if (seed.text) texts.set(`text-${id}`, seed.text);
      insert("triggers", {
        ...scope,
        id: `t-${id}`,
        thread_id: seed.thread ?? main,
        idempotency_key: `key-${id}`,
        source_type: seed.source ?? "user_message",
        source_id: `source-${id}`,
        payload_ref: `text-${id}`,
        source_proof_ref: "proof",
        occurred_at: seed.at,
      });
      insert("runs", {
        ...scope,
        id,
        thread_id: seed.thread ?? main,
        session_id: "session",
        trigger_id: `t-${id}`,
        revision: 0,
        status,
        created_at: seed.at,
        updated_at: later(seed.at, (seed.lastsSeconds ?? 1) * SECOND),
      });
      if (seed.firstTextAfterSeconds !== undefined)
        insert("run_first_text_observations", {
          ...scope,
          run_id: id,
          first_text_at: later(seed.at, seed.firstTextAfterSeconds * SECOND),
        });
      if (seed.startedAfterSeconds !== undefined)
        insert("run_starts", {
          ...scope,
          run_id: id,
          waited_for_run_id: seed.waitedFor ?? null,
          started_at: later(seed.at, seed.startedAfterSeconds * SECOND),
        });
      if (seed.failure)
        insert("run_coordination_checkpoints", {
          ...scope,
          run_id: id,
          revision: 1,
          phase: "failed",
          runtime_event_count: 0,
          terminal_status: "failed",
          diagnostic_code: seed.failure,
          updated_at: seed.at,
        });
      for (const call of seed.tools ?? [])
        insert("tool_call_observations", {
          ...scope,
          run_id: id,
          tool_call_id: next("tool"),
          tool: call.tool,
          error_code: call.errorCode ?? null,
          outcome: call.outcome ?? "succeeded",
          duration_ms: 1000,
          occurred_at: seed.at,
        });
      if (seed.ending)
        insert("run_ending_observations", {
          ...scope,
          run_id: id,
          ending: seed.ending.kind,
          confidence: seed.ending.kind === "unchecked" ? null : 900,
          steps_succeeded: seed.ending.succeeded ?? 0,
          steps_failed: seed.ending.failed ?? 0,
          waiting: seed.ending.waiting ?? 0,
          went_on: seed.ending.wentOn ?? 0,
          would_go_on: seed.ending.wouldGoOn ? 1 : 0,
          first_gap: seed.ending.firstGap ?? null,
          unchecked_reason: seed.ending.kind === "unchecked" ? "UNAVAILABLE" : null,
          recorded_at: seed.at,
        });
      if (seed.costMicros !== undefined || seed.unconfirmedMicros !== undefined) {
        insert("model_budget_accounts", {
          ...scope,
          account_id: `run:${id}`,
          parent_kind: "run",
          run_id: id,
          data_classification: "private",
          reserved_cost_micros: 0,
          spent_cost_micros: 0,
          status: "active",
          revision: 0,
        });
        if (seed.costMicros !== undefined)
          spend(id, seed.at, seed.costMicros, seed.costMicros, seed.pricedAs);
        if (seed.unconfirmedMicros !== undefined)
          spend(id, seed.at, null, seed.unconfirmedMicros, seed.pricedAs);
      }
      if (seed.input !== undefined)
        usage(id, later(seed.at, SECOND), "chat", seed.input, seed.cacheRead ?? 0, seed.model);
      if (seed.compacted)
        usage(id, later(seed.at, (seed.compactedAfterSeconds ?? 2) * SECOND), "compaction", 10, 0);
      return id;
    };

    const setAside = (runId: string) =>
      insert("run_set_asides", {
        ...scope,
        run_id: runId,
        thread_id: main,
        set_aside_at: "2026-12-20T00:00:03.000Z",
        reason: "owner_words",
        after_sequence: 1,
      });

    const price = (
      at: string,
      micros: { input: number; output: number; read: number; write: number },
    ) => {
      const id = next("priced");
      insert("model_invocation_identities", {
        ...scope,
        run_id: `run-of-${id}`,
        logical_slot: "slot",
        sequence: 1,
        invocation_id: id,
        model_ref: "m",
        provider: "claude",
        model: "sonnet",
        data_classification: "private",
        source: "agent-stream",
        ordinal: 1,
        pricing_input: micros.input,
        pricing_output: micros.output,
        pricing_cache_read: micros.read,
        pricing_cache_write: micros.write,
        pricing_fingerprint: "f",
        estimated_cost_micros: 0,
        budget_account_id: "account",
        budget_operation_key: id,
        authority_lease_id: "lease",
        authority_deployment_id: "deployment",
        authority_epoch: 1,
        authority_fencing_token: 1,
        execution_lease_id: "exec",
        execution_expected_lease_revision: 0,
        execution_authority_lease_id: "lease",
        execution_authority_fencing_token: 1,
        execution_deployment_id: "deployment",
        execution_authority_epoch: 1,
        execution_fencing_token: 1,
        execution_consumer_id: "consumer",
        status: "released",
        reserved_at: at,
        released_at: at,
      });
    };

    const keepWarm = (seed: {
      readonly at: string;
      readonly read: number;
      readonly rewrite: number;
    }) =>
      insert("model_usage_observations", {
        ...scope,
        run_id: next("cache-keepalive"),
        invocation_id: next("call"),
        purpose: "cache-keepalive",
        source: "agent-stream",
        provider: "claude",
        model: "sonnet",
        input_tokens: seed.read + seed.rewrite,
        output_tokens: 1,
        cache_read_tokens: seed.read,
        cache_write_tokens: seed.rewrite,
        cache_write_5m_tokens: 0,
        cache_write_1h_tokens: seed.rewrite,
        cache_reported: 1,
        occurred_at: seed.at,
      });

    const wake = (seed: {
      readonly at: string;
      readonly kind: string;
      readonly outcome?: string | null;
      readonly status?: string;
      readonly runId?: string;
    }) => {
      const id = next("wake");
      insert("inbox_events", {
        ...scope,
        id,
        source_kind: seed.kind,
        source_ref: `ref-${id}`,
        source_version: "1",
        external_content: 0,
        from_owner: 0,
        priority: 5,
        thread_id: main,
        status: seed.status ?? "done",
        outcome: seed.outcome ?? null,
        run_id: seed.runId ?? `run-of-${id}`,
        created_at: seed.at,
        updated_at: seed.at,
      });
    };

    const nextReview = (dueAt: string) =>
      insert("main_thread_reviews", {
        ...scope,
        id: next("review"),
        due_at: dueAt,
        set_by: "launch",
        status: "active",
        created_at: dueAt,
        updated_at: dueAt,
      });

    const action = (seed: {
      readonly at: string;
      readonly capability: string;
      readonly state?: string;
      readonly basis?: string;
      readonly error?: string;
      readonly undoOf?: string;
      readonly title?: string;
    }): string => {
      const id = next("action");
      insert("action_ledger", {
        ...scope,
        id,
        run_id: `run-of-${id}`,
        tool_call_id: `call-${id}`,
        thread_id: main,
        tool: "tool",
        capability_ref: seed.capability,
        detail: JSON.stringify({ zh: "办了一件事", en: "did", ja: "した" }),
        title: seed.title ?? null,
        undo: "program",
        state: seed.state ?? "done",
        basis: seed.basis ?? "policy",
        error_code: seed.error ?? null,
        created_at: seed.at,
        started_at: seed.at,
        settled_at: seed.at,
        undo_of: seed.undoOf ?? null,
      });
      return id;
    };

    const job = (seed: {
      readonly at: string;
      readonly status: "open" | "returned" | "stopped";
      readonly title?: string;
      readonly brief?: string;
      readonly waitingApproval?: boolean;
      readonly round?: Omit<RunSeed, "at" | "thread">;
    }) => {
      const thread = next("job");
      if (seed.brief) texts.set(`brief-${thread}`, seed.brief);
      insert("subthreads", {
        ...scope,
        thread_id: thread,
        parent_thread_id: main,
        matter: "m",
        open_key: `key-${thread}`,
        opened_by_run_id: "run-parent",
        brief_ref: `brief-${thread}`,
        classification: "private",
        status: seed.status,
        created_at: seed.at,
        updated_at: seed.at,
        approval_run_id: seed.waitingApproval ? "run-ask" : null,
        title: seed.title ?? null,
      });
      return seed.round
        ? run({ source: "schedule", ...seed.round, at: seed.at, thread })
        : undefined;
    };

    const trial = (seed: {
      readonly at: string;
      readonly name: string;
      readonly source: "self_proposed" | "owner_asked" | "imported";
      readonly state: "running" | "better" | "not_better";
      readonly run: string;
      readonly spentMicros?: number;
    }) => {
      const id = next("trial");
      insert("skill_trials", {
        ...scope,
        id,
        name: seed.name,
        source: seed.source,
        content_ref: "content",
        digest: "0".repeat(64),
        plan_ref: "plan",
        evidence_ref: "evidence",
        run_id: seed.run,
        tool_call_id: id,
        state: seed.state,
        result_ref: seed.state === "running" ? null : "result",
        created_at: seed.at,
        settled_at: seed.state === "running" ? null : seed.at,
      });
      if (seed.spentMicros !== undefined)
        insert("skill_trial_grades", {
          trial_id: id,
          task_id: "task",
          arm: "candidate",
          grade_ref: "grade",
          spent_micros: seed.spentMicros,
          graded_at: seed.at,
        });
    };

    const release = (at: string, name: string, title: string, pr: number) => {
      const sha = name.padEnd(40, "0");
      insert("service_release_starts", {
        ...scope,
        release: `r-c${sha.slice(0, 12)}`,
        started_at: at,
      });
      history.commits = [
        ...history.commits,
        { sha, at, pr, title, deployable: true, version: `2026.${pr}` },
      ];
    };

    const evalRound = (seed: {
      readonly asksModel?: boolean;
      readonly passed?: boolean;
      readonly stillStandsAt?: string;
      readonly voided?: "quota";
      readonly suite: string;
      readonly title: string | null;
      readonly at: string;
      readonly questions: readonly {
        readonly id: string;
        readonly ok: boolean;
        readonly kind?: "direct" | "inferential" | "unrelated";
      }[];
    }) => {
      rounds.push({
        suite: seed.suite,
        title: seed.title,
        features: ["memory"],
        commit: String(rounds.length + 1).padStart(40, "0"),
        recordedAt: seed.at,
        questionsSha256: "same",
        inputsSha256: null,
        asksModel: seed.asksModel ?? false,
        stillStandsAt: seed.stillStandsAt ?? null,
        voided: seed.voided ?? null,
        passed: seed.passed ?? seed.questions.every((entry) => entry.ok),
        questions: seed.questions.map((entry) => ({
          id: entry.id,
          ok: entry.ok,
          title: `题目 ${entry.id}`,
          reason: null,
          kind: entry.kind ?? null,
          ms: null,
          usd: null,
        })),
        exam: null,
      });
    };

    const voiceScope = { ownerId: owner as never, agentId: agent as never };
    const voiceCalls = repository.voiceCalls();
    const talk = async (seed: {
      readonly at: string;
      readonly seconds: number;
      readonly hourlyMicros: number;
    }) => {
      const callId = `${owner}-call-${seed.at}`;
      const call = { ...voiceScope, callId };
      await voiceCalls.asked({ ...call, threadId: main as never, askedAt: seed.at });
      await voiceCalls.ready({
        ...call,
        readyAt: seed.at,
        hourlyMicros: seed.hourlyMicros,
        idleSeconds: 0,
      });
      await voiceCalls.ended({
        ...call,
        endedAt: new Date(Date.parse(seed.at) + seed.seconds * SECOND).toISOString(),
        reason: "owner",
      });
    };
    const credit = new VoiceCredit({
      scope: voiceScope,
      store: voiceCalls,
      host: { spending: async () => ({ meteredMicros: 0, billedMicros: 0 }) },
      creditMicros: voiceCreditMicros ?? 1,
      copies: 1,
      clock: { now: () => now },
      onMeterFailed: (error) => {
        throw error;
      },
    });

    const control = new ProductionDeveloperControl({
      ownerId: owner,
      agentId: agent,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      metrics: repository.developerMetrics(),
      releaseHistory: async () => history,
      evalRounds: async () => rounds,
      clock: { now: () => now },
      question: async (ref) => texts.get(ref) ?? null,
      contextLimits: contextLimitsOf([]),
      models: [],
      ...options,
      ...(voiceCreditMicros === undefined
        ? {}
        : { voiceUsage: async () => voiceUsageOf(await credit.state(await credit.spending())) }),
    });

    const read = async (
      screen: DeveloperScreenName | RetiredDeveloperScreenName,
      target: string | null = null,
      range: { readonly from?: string; readonly to?: string } = {},
    ): Promise<DeveloperScreen> => {
      const snapshot = await control.query(
        gatewayV2MessageSchema.parse({
          schemaVersion: "gateway.v2",
          kind: "query",
          type: "developer.screen.read",
          messageId: "message-developer",
          correlationId: "correlation-developer",
          causationId: null,
          dataClassification: "private",
          risk: "low",
          authorizationRef: null,
          scope: { ownerId: owner, agentId: agent },
          authority: { deploymentId: "deployment", authorityEpoch: 1, fencingToken: 1 },
          actor: { actorType: "owner", actorId: owner },
          payload: {
            screen,
            target,
            from: range.from ? Date.parse(range.from) : null,
            to: range.to ? Date.parse(range.to) : null,
          },
        }) as never,
      );
      if (snapshot.type !== "developer.screen.snapshot") throw new Error(snapshot.type);
      gatewayV2MessageSchema.parse(snapshot);
      return snapshot.payload;
    };

    const reconnect = (name: string, at: string) =>
      insert("app_connections", {
        ...scope,
        name,
        tokens_ref: "t",
        status: "needs_reconnect",
        connected_at: at,
        updated_at: at,
      });

    const missed = (runId: string, at: string) =>
      insert("missed_records", {
        ...scope,
        id: next("missed"),
        run_id: runId,
        record_ref: "p",
        quoted_messages: 1,
        quoted_memories: 0,
        created_at: at,
      });

    return {
      run,
      setAside,
      price,
      keepWarm,
      talk,
      wake,
      nextReview,
      action,
      job,
      trial,
      release,
      evalRound,
      reconnect,
      missed,
      read,
    };
  };

  return {
    scene,
    stateRoot,
    close: async () => {
      database.close();
      await repository.close();
      await rm(stateRoot, { recursive: true, force: true });
    },
  };
}

export type DeveloperScene = ReturnType<Awaited<ReturnType<typeof developerWorld>>["scene"]>;

export function minutesAfter(at: string, minutes: number): string {
  return new Date(Date.parse(at) + minutes * MINUTE).toISOString();
}

export function verdictOf(screen: DeveloperScreen) {
  const [first] = screen.blocks;
  if (first?.kind !== "verdict") throw new Error(`${screen.screen} 的第一块不是结论`);
  return first;
}

export function blocksOf<K extends DeveloperBlock["kind"]>(
  screen: DeveloperScreen,
  kind: K,
): Extract<DeveloperBlock, { kind: K }>[] {
  return screen.blocks.filter(
    (block): block is Extract<DeveloperBlock, { kind: K }> => block.kind === kind,
  );
}

export function rowsUnder(screen: DeveloperScreen, title: string): readonly DeveloperRow[] {
  const at = screen.blocks.findIndex((block) => block.kind === "section" && block.title === title);
  const card = screen.blocks[at + 1];
  if (at < 0 || card?.kind !== "card")
    throw new Error(
      `没有“${title}”这一组，有的是：${blocksOf(screen, "section")
        .map((block) => block.title)
        .join("、")}`,
    );
  return card.rows;
}

export function shown(rows: readonly DeveloperRow[]) {
  return rows.map(({ title, value, detail }) => [title, value, detail]);
}
