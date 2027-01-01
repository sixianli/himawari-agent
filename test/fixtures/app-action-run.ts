import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type CardReworded,
  createProactiveSeal,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type JudgmentPort,
  type OwnerPreferenceLocale,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import {
  ProductionAppConnections,
  type ProductionAppConnectionsOptions,
} from "@himawari-agent/platform-node";
import { DeterministicIdGenerator, DeterministicPayloadProtector } from "@himawari-agent/testing";
import { afterEach, expect } from "vitest";
import { AppCallWording } from "../../apps/agent-service/src/app-call-wording.js";
import {
  AppThingNames,
  sealedAppThingNames,
} from "../../apps/agent-service/src/app-thing-names.js";
import {
  appToolNotes,
  configuredAppToolEffects,
} from "../../apps/agent-service/src/app-tool-effects.js";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import {
  APP_ACTION_CAPABILITY_REF,
  type AppCodeComputer,
  ProductionAppTools,
} from "../../apps/agent-service/src/production-app-tools.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import { loopbackMcpApp } from "./loopback-mcp-app.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "./sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.now() + 600_000).toISOString();
const CLIENT = { id: "Iv1.github-app", secret: "fixture" };
const { secret } = CLIENT;
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const execs: { readonly ownerId: string; readonly allowedDomains: readonly string[] }[] = [];
export const localComputer: AppCodeComputer = {
  exec: (input) =>
    new Promise((resolve, reject) => {
      execs.push({ ownerId: input.ownerId, allowedDomains: input.allowedDomains });
      const [command, ...rest] = input.argv;
      const child = spawn(command ?? "", rest, { stdio: ["pipe", "pipe", "pipe"] });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      const timer = setTimeout(
        () => child.kill("SIGKILL"),
        Date.parse(input.deadlineAt) - Date.now(),
      );
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          exitCode: code ?? 124,
          stdout: new Uint8Array(Buffer.concat(stdout)),
          stderr: new Uint8Array(Buffer.concat(stderr)),
          truncated: false,
        });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(Buffer.from(input.stdin));
    }),
};

export const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  execs.splice(0);
  for (const close of closers.splice(0).reverse()) await close();
});

export async function appActionRun(
  options: {
    readonly judge?: JudgmentPort;
    readonly readAhead?: boolean;
    readonly computer?: boolean;
    readonly writeWords?: (prompt: string) => Promise<string>;
    readonly locale?: OwnerPreferenceLocale;
    readonly app?: Parameters<typeof loopbackMcpApp>[1];
    readonly hold?: {
      readonly seconds: number;
      readonly whileWaiting: (waitedMs: number) => Promise<void>;
    };
  } = {},
) {
  let waited = 0;
  const resource = await openRepository();
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, 'thread-capability-invocation', 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, T1, RUN_ID);
  database.close();
  const { repository } = resource;
  closers.push(async () => {
    await repository.close();
    await rm(resource.stateRoot, { recursive: true, force: true });
  });
  const app = loopbackMcpApp(CLIENT, options.app);
  await app.start();
  closers.push(() => app.stop());
  let now = T1;
  const clock = { now: () => now };
  const advance = (milliseconds: number) => {
    now = new Date(Date.parse(now) + milliseconds).toISOString();
  };
  const definition = (name: string, title: string) => ({
    name,
    title,
    serverUrl: `${app.origin}/mcp`,
    clientId: CLIENT.id,
    clientSecret: secret,
  });
  let listed: ProductionAppConnectionsOptions["onToolsListed"];
  const connections = new ProductionAppConnections({
    onToolsListed: (...found) => listed?.(...found),
    scope,
    store: repository.appConnections(),
    seal: createProactiveSeal({
      payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
      protector: new DeterministicPayloadProtector(),
      ids: new DeterministicIdGenerator(),
    }),
    definitions: [
      definition("github", "GitHub"),
      definition("notes", "Notes"),
      definition("drive", "Drive"),
    ],
    publicOrigin: "https://himawari.example",
    now: () => clock.now(),
  });
  const connect = async (name: string) => {
    const started = await connections.begin({
      deviceId: "device-a",
      connection: name,
      callbackScheme: "win.example.himawari",
    });
    const answer = await fetch(started?.kind === "browser" ? started.authorizationUrl : "", {
      redirect: "manual",
    });
    const back = new URL(answer.headers.get("location") ?? "");
    connections.callback({
      state: back.searchParams.get("state"),
      code: back.searchParams.get("code"),
      error: back.searchParams.get("error"),
      iss: back.searchParams.get("iss"),
    });
    expect(
      await connections.complete({
        deviceId: "device-a",
        state: back.searchParams.get("state") ?? "",
      }),
    ).toBe("connected");
  };
  await connect("github");
  await connect("notes");

  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:app-action:${++sequence}` };
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const allowances = new OwnerAllowances({
    configuration: scope,
    state: repository,
    store,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const reworded: CardReworded[] = [];
  const ownerScope = new OwnerScopeAuthorization({
    allowances,
    externalContent,
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source,
    registry,
    ledger: repository.actionLedger(),
    ...(options.hold
      ? {
          hold: {
            seconds: async () => options.hold?.seconds ?? 0,
            sleep: async (milliseconds: number) => {
              advance(milliseconds);
              waited += milliseconds;
              await options.hold?.whileWaiting(waited);
            },
          },
        }
      : {}),
    clock,
    ids,
    intentLifetimeMs: 600_000,
    readLocale: async () => options.locale ?? null,
    onCardReworded: (card) => reworded.push(card),
  });
  const notes = appToolNotes({
    configuration: scope,
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const effects = configuredAppToolEffects({ judge: options.judge, notes });
  const nameStore = () =>
    sealedAppThingNames({
      configuration: scope,
      notes,
      seal: createProactiveSeal({
        payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
        protector: new DeterministicPayloadProtector(),
        ids: { next: (prefix: string) => `${prefix}:app-names:${++sequence}` },
      }),
      clock,
    });
  const { writeWords } = options;
  const wording = () =>
    new AppCallWording({
      ...(writeWords ? { write: writeWords } : {}),
      notes,
      names: new AppThingNames(nameStore()),
      readLocale: async () => options.locale ?? null,
      holdSeconds: async () => options.hold?.seconds ?? 0,
    });
  if (options.readAhead) listed = (app, found) => void effects.readAhead(app, found);
  const f = runtimeToolFixture();
  const tools = new ProductionRuntimeTools({
    ...f.options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    apps: new ProductionAppTools({
      connections,
      ...(options.computer === false
        ? {}
        : { code: { computer: localComputer, ownerId: OWNER_ID } }),
      effects,
      wording: wording(),
    }),
    ownerScope,
    ledger: repository.actionLedger(),
    externalContent,
    toolActions: registry,
    clock,
  });
  await tools.listAuthorized(RUN_ID);
  const call = (toolCallId: string, args: RuntimeToolInvocation["arguments"]) =>
    ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef: APP_ACTION_CAPABILITY_REF,
      arguments: args,
      dataClassification: "private",
      executionDeadlineAt: DEADLINE,
    }) satisfies RuntimeToolInvocation;
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const marks = async () => (await externalContent.read(RUN_ID)).map(({ origin }) => origin).sort();
  const answer = async (pending: GovernedApprovalRequest | undefined, approved: boolean) => {
    if (!pending) throw new Error("approval expected");
    const intent = pending.intentSnapshot as GovernedActionIntent;
    const response = approved
      ? {
          decision: "approved" as const,
          recentAuthenticationRef: null,
          grant: new GrantService({ store, clock, ids }).create({
            kind: "one_time",
            intent,
            approvalRequestId: pending.id,
            expiresAt: intent.expiresAt,
            maxUses: 1,
            maxTotalCostMicros: 0,
            scope: {
              capabilityRef: intent.capabilityRef,
              capabilityVersion: intent.capabilityVersion,
              operations: [intent.operation],
              exactResourceRef: intent.resourceRef,
              resourceIdentities: [...intent.resourceRefs],
              resourcePrefixes: [],
              maxDataClassification: intent.dataClassification,
              sideEffects: [intent.sideEffect],
              maxCostMicrosPerUse: 0,
              maxFrequency: intent.frequency,
              disclosure: intent.disclosure,
              recipients: [...intent.recipients],
              credentialOrAccessChange: false,
            },
          }),
        }
      : { decision: "denied" as const };
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response,
    });
  };
  const run = (toolCallId: string, code: string) => call(toolCallId, { action: "run", code });
  const ledger = () =>
    repository.actionLedger().list({ ownerId: OWNER_ID, agentId: AGENT_ID, limit: 50 });
  const withdraw = (id: string) =>
    repository.actionLedger().withdraw({ ...scope, id, at: clock.now() });
  const allow = async (
    card: GovernedApprovalRequest | undefined,
    allowFor: "this_task" | "always" = "this_task",
  ) => {
    await answer(card, true);
    advance(1_000);
    return allowances.set({ approvalRequestId: card?.id ?? "", allowFor, days: null });
  };
  const allowDirectly = async (tool: string, allowFor: "this_task" | "always" = "this_task") => {
    const direct = call(`call:allow:${tool}`, {
      action: "call",
      app: "github",
      tool,
      arguments: { title: "Allowed" },
    });
    await tools.execute(direct);
    const id = await allow((await approvals()).at(-1), allowFor);
    expect((await tools.execute(direct)).outcome).toBe("succeeded");
    app.calls.splice(0);
    return id;
  };
  const stored = (prefix: string) => {
    const reader = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    try {
      return reader
        .prepare("SELECT value_json FROM product_state_records WHERE substr(key, 1, ?) = ?")
        .all(prefix.length, prefix)
        .map((row) => JSON.parse((row as { value_json: string }).value_json) as unknown);
    } finally {
      reader.close();
    }
  };
  return {
    app,
    stored,
    notes,
    tools,
    call,
    run,
    approvals,
    answer,
    advance,
    execs,
    marks,
    ledger,
    withdraw,
    connections,
    allowances,
    allow,
    allowDirectly,
    wording,
    ownerScope,
    registry,
    store,
    clock,
    reworded,
  };
}
