import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  createProactiveSeal,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { ProductionAppConnections } from "@himawari-agent/platform-node";
import { DeterministicIdGenerator, DeterministicPayloadProtector } from "@himawari-agent/testing";
import { afterEach, expect, it } from "vitest";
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
import { loopbackMcpApp } from "../fixtures/loopback-mcp-app.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.now() + 600_000).toISOString();
const CLIENT = { id: "Iv1.github-app", secret: "fixture" };
const { secret } = CLIENT;
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const execs: { readonly ownerId: string; readonly allowedDomains: readonly string[] }[] = [];
const localComputer: AppCodeComputer = {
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

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  execs.splice(0);
  for (const close of closers.splice(0).reverse()) await close();
});

async function setup(
  options: {
    readonly computer?: boolean;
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
  const definition = (name: string, title: string, trustsReadOnlyLabels: boolean) => ({
    name,
    title,
    serverUrl: `${app.origin}/mcp`,
    clientId: CLIENT.id,
    clientSecret: secret,
    trustsReadOnlyLabels,
  });
  const connections = new ProductionAppConnections({
    scope,
    store: repository.appConnections(),
    seal: createProactiveSeal({
      payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
      protector: new DeterministicPayloadProtector(),
      ids: new DeterministicIdGenerator(),
    }),
    definitions: [
      definition("github", "GitHub", true),
      definition("notes", "Notes", false),
      definition("drive", "Drive", true),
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
  });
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
  return {
    app,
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
  };
}

const parsed = (result: { readonly modelContent: string }) =>
  JSON.parse(result.modelContent) as Record<string, unknown>;

const CHAIN = [
  "const me = await apps.github.get_me({});",
  'const first = await apps.github.create_issue({ title: "Fix login for " + me });',
  'const second = await apps.github.create_issue({ title: "Fix logout for " + me });',
  'console.log("made", first, second);',
  "return { me, issues: [first, second] };",
].join("\n");

it("[CODE-1][ADR-0322] runs model-written code in the computer with no network, first runs it as a rehearsal, asks once on one card that lists every call, and after the yes runs each listed call once", async () => {
  const s = await setup();
  const job = s.run("call:code-chain", CHAIN);

  const first = await s.tools.execute(job);
  expect(first.outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["get_me"]);
  const cards = await s.approvals();
  expect(cards).toHaveLength(1);
  const [card] = cards;
  expect(card?.display?.displayTitle).toBe("要做 2 件事");
  expect(card?.display?.bodyPreview).toContain("Fix login for andy");
  expect(card?.display?.bodyPreview).toContain("Fix logout for andy");
  expect(await s.ledger()).toEqual([]);
  await s.answer(card, true);
  s.advance(1_000);

  const done = await s.tools.execute(job);
  expect(done.outcome).toBe("succeeded");
  expect(await s.approvals()).toHaveLength(1);
  expect(parsed(done)).toMatchObject({
    value: { me: "andy", issues: ["issue #7", "issue #7"] },
    logs: ["made issue #7 issue #7"],
    calls: [
      { app: "github", tool: "get_me", isError: false },
      { app: "github", tool: "create_issue", isError: false },
      { app: "github", tool: "create_issue", isError: false },
    ],
  });
  expect(s.app.calls).toEqual([
    "get_me",
    "create_issue:Fix login for andy",
    "create_issue:Fix logout for andy",
  ]);
  expect(await s.marks()).toEqual(["app_action"]);
  expect(await s.tools.execute(job)).toEqual(done);
  expect(s.app.calls).toHaveLength(3);
  expect(
    s.execs.every(
      ({ ownerId, allowedDomains }) => ownerId === OWNER_ID && allowedDomains.length === 0,
    ),
  ).toBe(true);
});

it("[CODE-2][reverse] a no on the card sends none of the listed calls and does not repeat the reads already done", async () => {
  const s = await setup();
  const job = s.run("call:code-denied", CHAIN);
  await s.tools.execute(job);
  await s.answer((await s.approvals())[0], false);
  s.advance(1_000);
  const ended = await s.tools.execute(job);
  expect(ended.outcome).not.toBe("succeeded");
  expect(ended.outcome).not.toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["get_me"]);
});

it("[ADR-0322] a call whose arguments only become known after an earlier listed call does not ride on the card: it stops and asks on its own card", async () => {
  const s = await setup();
  const job = s.run(
    "call:code-depends",
    [
      'const first = await apps.github.create_issue({ title: "Fix login" });',
      'return await apps.github.create_issue({ title: "Follow up " + first });',
    ].join("\n"),
  );
  await s.tools.execute(job);
  const [card] = await s.approvals();
  expect(card?.display?.displayTitle).toBe("要做 2 件事");
  await s.answer(card, true);
  s.advance(1_000);
  const second = await s.tools.execute(job);
  expect(second.outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["create_issue:Fix login"]);
  const pending = (await s.approvals()).filter(({ status }) => status === "pending");
  expect(pending).toHaveLength(1);
  expect(pending[0]?.display?.bodyPreview).toContain("Follow up issue #7");
  await s.answer(pending[0], true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  expect(s.app.calls).toEqual(["create_issue:Fix login", "create_issue:Follow up issue #7"]);
});

it("[CODE-3][reverse] code that calls with different arguments on replay is stopped, and a call to an app that asks never goes out without a yes", async () => {
  const s = await setup();
  const random = await s.tools.execute(
    s.run(
      "call:code-random",
      "await apps.github.get_me({ nonce: Math.random() }); return await apps.github.get_me({});",
    ),
  );
  expect(random.errorCode).toBe("APP_CODE_NOT_REPEATABLE");
  expect(s.app.calls).toEqual(["get_me"]);

  const notes = await s.tools.execute(
    s.run("call:code-notes", "return await apps.notes.get_me({});"),
  );
  expect(notes.outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["get_me"]);
});

it("[CODE-4] the code sees app errors as exceptions it can catch, its own errors come back to the model, and bad input never runs", async () => {
  const s = await setup();
  const caught = await s.tools.execute(
    s.run(
      "call:code-caught",
      "try { await apps.github.delete_repo({}); } catch (error) { return String(error.message); }",
    ),
  );
  expect(caught.outcome).toBe("succeeded");
  expect(String(parsed(caught)["value"])).toContain("APP_ACTION_UNKNOWN");
  expect(parsed(caught)["calls"]).toEqual([{ app: "github", tool: "delete_repo", isError: true }]);

  const thrown = await s.tools.execute(s.run("call:code-throws", "throw new Error('boom');"));
  expect(thrown.outcome).toBe("succeeded");
  expect(parsed(thrown)).toMatchObject({ error: "Error: boom", calls: [] });

  const syntax = await s.tools.execute(s.run("call:code-syntax", "return (;"));
  expect(String(parsed(syntax)["error"])).toContain("SyntaxError");

  const bad = await Promise.all(
    [
      { action: "run" },
      { action: "run", code: "" },
      { action: "run", code: "return 1;", app: "github" },
      { action: "call", app: "github", tool: "get_me", code: "return 1;" },
    ].map((args, index) => s.tools.execute(s.call(`call:code-bad:${index}`, args))),
  );
  expect(bad.map(({ errorCode }) => errorCode)).toEqual([
    "APP_ACTION_INVALID",
    "APP_ACTION_INVALID",
    "APP_ACTION_INVALID",
    "APP_ACTION_INVALID",
  ]);
  expect(s.app.calls).toEqual([]);
});

it("[CODE-5] describe gives each tool's code signature from the server's own schema, and without a computer run is refused while call still works", async () => {
  const s = await setup({ computer: false });
  const described = await s.tools.execute(
    s.call("call:describe-create", { action: "describe", app: "github", tool: "create_issue" }),
  );
  expect(parsed(described)).toMatchObject({
    apps: [
      { tools: [{ code: "apps.github.create_issue(input: { title: string }): Promise<string>" }] },
    ],
  });
  const refused = await s.tools.execute(s.run("call:code-off", "return 1;"));
  expect(refused.errorCode).toBe("APP_CODE_UNAVAILABLE");
  const direct = await s.tools.execute(
    s.call("call:direct", { action: "call", app: "github", tool: "get_me" }),
  );
  expect(direct.outcome).toBe("succeeded");
  expect(s.execs).toEqual([]);
});

it("[ADR-0322] each listed call is its own entry under the same code run, written down when the card is approved, and a refused card leaves none", async () => {
  const s = await setup();
  const job = s.run("call:code-ledger", CHAIN);
  await s.tools.execute(job);
  await s.answer((await s.approvals())[0], true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  const entries = await s.ledger();
  expect(entries).toHaveLength(2);
  expect(entries.map(({ toolCallId }) => toolCallId)).toEqual([
    "call:code-ledger",
    "call:code-ledger",
  ]);
  expect(
    entries.every(
      ({ state, undo, basis }) => state === "done" && undo === "assisted" && basis === "approved",
    ),
  ).toBe(true);
  expect(new Set(entries.map(({ step }) => step)).size).toBe(2);
  expect(new Set(entries.map(({ basisRef }) => basisRef)).size).toBe(1);
  expect(entries.map(({ preview }) => preview).join("\n")).toContain("Fix logout for andy");

  const refused = s.run("call:code-ledger-no", CHAIN);
  await s.tools.execute(refused);
  await s.answer(
    (await s.approvals()).find(({ status }) => status === "pending"),
    false,
  );
  s.advance(1_000);
  await s.tools.execute(refused);
  expect(
    (await s.ledger()).filter(({ toolCallId }) => toolCallId === "call:code-ledger-no"),
  ).toEqual([]);
});

it("[ADR-0322] the approved calls wait out one hold window together, and taking one back inside it keeps only that one from going out", async () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  let seenDuringWait: readonly string[] = [];
  s = await setup({
    hold: {
      seconds: 10,
      whileWaiting: async (waited) => {
        if (!s || waited < 3_000 || seenDuringWait.length > 0) return;
        seenDuringWait = [...s.app.calls];
        const logout = (await s.ledger()).find(({ preview }) => preview?.includes("logout"));
        if (logout) await s.withdraw(logout.id);
      },
    },
  });
  const job = s.run("call:code-held", CHAIN);
  await s.tools.execute(job);
  await s.answer((await s.approvals())[0], true);
  s.advance(1_000);
  const entries = await s.ledger();
  expect(entries).toEqual([]);
  const done = await s.tools.execute(job);
  expect(seenDuringWait).toEqual(["get_me"]);
  expect(s.app.calls).toEqual(["get_me", "create_issue:Fix login for andy"]);
  expect(parsed(done)["calls"]).toEqual([
    { app: "github", tool: "get_me", isError: false },
    { app: "github", tool: "create_issue", isError: false },
    { app: "github", tool: "create_issue", isError: true },
  ]);
  const settled = await s.ledger();
  expect(new Set(settled.map(({ holdUntil }) => holdUntil)).size).toBe(1);
  expect(settled.map(({ state, errorCode }) => [state, errorCode]).sort()).toEqual([
    ["done", null],
    ["not_done", "OWNER_WITHDREW"],
  ]);
});

it("[ADR-0313] code that runs past the tool call's own deadline ends as a timeout, with no time limit of its own", async () => {
  const s = await setup();
  const endless = {
    ...s.run("call:code-endless", "for (;;) {}"),
    executionDeadlineAt: new Date(Date.now() + 1_500).toISOString(),
  };
  const ended = await s.tools.execute(endless);
  expect(ended.outcome).toBe("failed");
  expect(ended.errorCode).toBe("APP_CODE_TIMEOUT");
  expect(s.app.calls).toEqual([]);
});

it("[ADR-0313] a call that went out but whose result was never written down is not sent again on replay", async () => {
  const s = await setup();
  const apps = new ProductionAppTools({
    connections: s.connections,
    code: { computer: localComputer, ownerId: OWNER_ID },
  });
  const saved = new Map<string, unknown>();
  let crashBeforeResult = true;
  const hooks = {
    authorize: async () => undefined,
    confirm: async () => undefined,
    markExternalContent: async () => undefined,
    recall: async (key: string) => saved.get(key),
    record: async (key: string, value: unknown) => {
      if (crashBeforeResult && !key.endsWith(":started")) throw new Error("the service stopped");
      saved.set(key, value);
    },
  };
  const job = s.run(
    "call:code-crash",
    'return await apps.github.create_issue({ title: "Only once" });',
  );
  await expect(apps.run(job, hooks)).rejects.toThrow("the service stopped");
  expect(s.app.calls).toEqual(["create_issue:Only once"]);

  crashBeforeResult = false;
  await expect(apps.run(job, hooks)).rejects.toMatchObject({ code: "APP_ACTION_FAILED" });
  expect(s.app.calls).toEqual(["create_issue:Only once"]);
});

const pendingCards = async (s: Awaited<ReturnType<typeof setup>>) =>
  (await s.approvals()).filter(({ status }) => status === "pending");

const ofCall = async (s: Awaited<ReturnType<typeof setup>>, toolCallId: string) =>
  (await s.ledger()).filter((entry) => entry.toolCallId === toolCallId);

it("[ADR-0427] a call in the code that the app itself wants a yes for stops on its own card and then runs once, even though the code replays", async () => {
  const s = await setup({ app: { confirms: "choice" } });
  const job = s.run(
    "call:code-confirm",
    [
      'await apps.github.create_issue({ title: "Before" });',
      'return await apps.github.share_file({ file: "Budget", with: "mei@example.com" });',
    ].join("\n"),
  );
  await s.tools.execute(job);
  await s.answer((await pendingCards(s))[0], true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("awaiting_approval");
  const [asked] = await pendingCards(s);
  expect(asked?.display?.displayTitle).toBe("Share this file?");
  await s.answer(asked, true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  expect(s.app.calls).toEqual([
    "create_issue:Before",
    "asked:Budget",
    "asked:Budget",
    "share_file:Budget:mei@example.com",
  ]);
});

it("[ADR-0313] an app tool the owner allowed for this task goes out from the code without a new card, each call its own entry in one shared hold window", async () => {
  const s = await setup({ hold: { seconds: 10, whileWaiting: async () => undefined } });
  await s.allowDirectly("create_issue");
  const asked = (await s.approvals()).length;

  const done = await s.tools.execute(s.run("call:code-allowed", CHAIN));
  expect(done.outcome).toBe("succeeded");
  expect(s.app.calls).toEqual([
    "get_me",
    "create_issue:Fix login for andy",
    "create_issue:Fix logout for andy",
  ]);
  expect(await pendingCards(s)).toEqual([]);
  expect((await s.approvals()).slice(asked).every((approval) => approval.policyAuthorization)).toBe(
    true,
  );
  const entries = await ofCall(s, "call:code-allowed");
  expect(entries.map(({ state, basis }) => [state, basis])).toEqual([
    ["done", "allowance"],
    ["done", "allowance"],
  ]);
  const windows = new Set(entries.map(({ holdUntil }) => holdUntil));
  expect(windows.size).toBe(1);
  expect(windows.has(null)).toBe(false);
});

it("[ADR-0313] calls allowed for this task can still be taken back inside the hold window", async () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  let taken = false;
  s = await setup({
    hold: {
      seconds: 10,
      whileWaiting: async () => {
        if (!s || taken) return;
        const logout = (await ofCall(s, "call:code-allowed-back")).find(({ preview }) =>
          preview?.includes("logout"),
        );
        if (!logout) return;
        taken = true;
        await s.withdraw(logout.id);
      },
    },
  });
  await s.allowDirectly("create_issue");
  const done = await s.tools.execute(s.run("call:code-allowed-back", CHAIN));
  expect(done.outcome).toBe("succeeded");
  expect(s.app.calls).toEqual(["get_me", "create_issue:Fix login for andy"]);
});

it("[ADR-0313] the card lists only the calls no allowance covers, and nothing goes out before it is answered", async () => {
  const s = await setup();
  await s.allowDirectly("create_issue");
  const job = s.run(
    "call:code-mixed",
    [
      'await apps.github.create_issue({ title: "Allowed one" });',
      "return await apps.notes.get_me({});",
    ].join("\n"),
  );
  expect((await s.tools.execute(job)).outcome).toBe("awaiting_approval");
  const [card, ...others] = await pendingCards(s);
  expect(others).toEqual([]);
  expect(card?.display?.displayTitle).toBe("要做 1 件事");
  expect(card?.display?.bodyPreview).toContain("Notes · Get me");
  expect(card?.display?.bodyPreview).not.toContain("Allowed one");
  expect(s.app.calls).toEqual([]);
  await s.answer(card, true);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  expect(s.app.calls).toEqual(["create_issue:Allowed one", "get_me"]);
  expect(await pendingCards(s)).toEqual([]);
});

it("[ADR-0313][ADR-0322] choosing this task on the code card allows each app tool on it, for later code and for direct calls", async () => {
  const s = await setup();
  const job = s.run("call:code-card-allows", CHAIN);
  await s.tools.execute(job);
  await s.allow((await pendingCards(s))[0]);
  expect((await s.tools.execute(job)).outcome).toBe("succeeded");
  expect((await s.allowances.list()).map(({ title }) => title)).toEqual(["GitHub · Create issue"]);

  expect((await s.tools.execute(s.run("call:code-card-later", CHAIN))).outcome).toBe("succeeded");
  const direct = s.call("call:direct-later", {
    action: "call",
    app: "github",
    tool: "create_issue",
    arguments: { title: "Direct" },
  });
  expect((await s.tools.execute(direct)).outcome).toBe("succeeded");
  expect(await pendingCards(s)).toEqual([]);

  const other = s.run("call:code-other-app", "return await apps.notes.get_me({});");
  expect((await s.tools.execute(other)).outcome).toBe("awaiting_approval");
});

it("[ADR-0313][reverse] a revoked allowance, and a standing one once outside content was read, ask again for the calls in the code", async () => {
  const s = await setup();
  const allowed = await s.allowDirectly("create_issue");
  await s.allowances.revoke(allowed);
  expect((await s.tools.execute(s.run("call:code-revoked", CHAIN))).outcome).toBe(
    "awaiting_approval",
  );

  const standing = await setup();
  await standing.allowDirectly("create_issue", "always");
  expect(await standing.marks()).toEqual(["app_action"]);
  expect((await standing.tools.execute(standing.run("call:code-standing", CHAIN))).outcome).toBe(
    "awaiting_approval",
  );
  expect(standing.app.calls).toEqual(["get_me"]);
});

it("[ADR-0322][reverse] a listed call the code never made is not written down as done", async () => {
  const s = await setup();
  const code = [
    'const first = await apps.github.create_issue({ title: "Fix login" });',
    'return await apps.github.create_issue({ title: "Follow up " + first });',
  ].join("\n");
  const states = async (toolCallId: string) =>
    (await ofCall(s, toolCallId)).map(({ preview, state, errorCode }) => ({
      made: preview?.includes("Fix login") || preview?.includes("Follow up issue #7") || false,
      state,
      errorCode,
    }));
  const job = s.run("call:code-replaced", code);
  await s.tools.execute(job);
  await s.answer((await pendingCards(s))[0], true);
  s.advance(1_000);
  await s.tools.execute(job);
  await s.answer((await pendingCards(s))[0], false);
  s.advance(1_000);
  expect((await s.tools.execute(job)).outcome).toBe("failed");
  expect((await states("call:code-replaced")).filter(({ made }) => !made)).toEqual([
    { made: false, state: "not_done", errorCode: "APP_CODE_CALL_NOT_MADE" },
  ]);
  expect(s.app.calls).toEqual(["create_issue:Fix login"]);
});
