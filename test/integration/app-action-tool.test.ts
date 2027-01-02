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
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import {
  APP_ACTION_CAPABILITY_REF,
  APP_ACTION_EXTERNAL_ORIGIN,
  ProductionAppTools,
} from "../../apps/agent-service/src/production-app-tools.js";
import { ProductionConnectAsks } from "../../apps/agent-service/src/production-connect-asks.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import { loopbackMcpApp } from "../fixtures/loopback-mcp-app.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();
const CLIENT = { id: "Iv1.github-app", secret: "fixture" };
const { secret } = CLIENT;
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function setup(options: Parameters<typeof loopbackMcpApp>[1] = {}) {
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
  const app = loopbackMcpApp(CLIENT, options);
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
  const connections = new ProductionAppConnections({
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
    clock,
  });
  const ownerScope = new OwnerScopeAuthorization({
    externalContent,
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    source,
    registry,
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const f = runtimeToolFixture();
  const asking = { wanted: true, drawsTheCard: false };
  const tools = new ProductionRuntimeTools({
    ...f.options,
    connectAsks: new ProductionConnectAsks({
      wanted: async () => asking.wanted,
      devices: async () => [{ access: asking.drawsTheCard ? [] : null }],
      locale: async () => "zh-CN",
      gmailStatus: async () => undefined,
    }),
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    apps: new ProductionAppTools({ connections }),
    ownerScope,
    externalContent,
    toolActions: registry,
    clock,
  });
  const offered = await tools.listAuthorized(RUN_ID);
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
  return {
    app,
    tools,
    offered,
    call,
    approvals,
    marks,
    answer,
    advance,
    connections,
    connect,
    asking,
  };
}

const parsed = (result: { readonly modelContent: string }) =>
  JSON.parse(result.modelContent) as Record<string, unknown>;

it("[APP-1] offers one fixed app_action tool, lists connected apps and their tools, and uses an officially read-only tool without asking", async () => {
  const s = await setup();
  const tool = s.offered.find(({ name }) => name === "app_action");
  expect(tool && "parameters" in tool ? tool.parameters : undefined).toMatchObject({
    required: ["action"],
  });
  expect(JSON.stringify(tool)).not.toContain("create_issue");

  const described = await s.tools.execute(s.call("call:describe", { action: "describe" }));
  expect(described.outcome).toBe("succeeded");
  expect(parsed(described)["apps"]).toEqual([
    { app: "drive", title: "Drive", status: "disconnected" },
    {
      app: "github",
      title: "GitHub",
      status: "connected",
      tools: [
        { name: "create_issue", description: "Open an issue", asksOwner: true },
        { name: "get_me", description: "Who is signed in", asksOwner: false },
      ],
    },
    {
      app: "notes",
      title: "Notes",
      status: "connected",
      tools: [
        { name: "create_issue", description: "Open an issue", asksOwner: true },
        { name: "get_me", description: "Who is signed in", asksOwner: false },
      ],
    },
  ]);
  const detail = await s.tools.execute(
    s.call("call:detail", { action: "describe", app: "github", tool: "create_issue" }),
  );
  expect(parsed(detail)["apps"]).toMatchObject([
    {
      app: "github",
      tools: [
        {
          name: "create_issue",
          inputSchema: { type: "object", properties: { title: { type: "string" } } },
        },
      ],
    },
  ]);

  const read = await s.tools.execute(
    s.call("call:read", { action: "call", app: "github", tool: "get_me" }),
  );
  expect(read.outcome).toBe("succeeded");
  expect(parsed(read)).toMatchObject({
    app: "github",
    tool: "get_me",
    isError: false,
    content: [{ type: "text", text: "andy" }],
  });
  expect(s.app.calls).toEqual(["get_me"]);
  expect(await s.approvals()).toEqual([]);
  expect(await s.marks()).toEqual([APP_ACTION_EXTERNAL_ORIGIN]);
});

it("[APP-2] asks the owner before a tool that is not officially read-only, runs it once after a yes, and shows the app and tool on the card", async () => {
  const s = await setup();
  const create = s.call("call:create", {
    action: "call",
    app: "github",
    tool: "create_issue",
    arguments: { title: "Fix login" },
  });
  const waiting = await s.tools.execute(create);
  expect(waiting.outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual([]);
  const [pending] = await s.approvals();
  expect(pending).toMatchObject({
    status: "pending",
    display: { displayTitle: "在 GitHub 里做一个改动" },
  });
  expect(pending?.display?.bodyPreview).toContain("Fix login");
  expect((pending?.intentSnapshot as GovernedActionIntent).targets).toEqual(
    expect.arrayContaining([
      { type: "app", ref: "github" },
      { type: "app-tool", ref: "create_issue" },
    ]),
  );
  await s.answer(pending, true);
  s.advance(1_000);
  const done = await s.tools.execute(create);
  expect(done.outcome).toBe("succeeded");
  expect(parsed(done)).toMatchObject({ content: [{ type: "text", text: "issue #7" }] });
  expect(await s.tools.execute(create)).toEqual(done);
  expect(s.app.calls).toEqual(["create_issue:Fix login"]);
});

it("[APP-3][reverse] a no from the owner sends nothing, and unknown or unconnected apps and bad input never reach the app", async () => {
  const s = await setup();
  const create = s.call("call:notes-create", {
    action: "call",
    app: "notes",
    tool: "create_issue",
    arguments: { title: "Packing list" },
  });
  expect((await s.tools.execute(create)).outcome).toBe("awaiting_approval");
  const [pending] = await s.approvals();
  expect(pending?.display?.displayTitle).toBe("在 Notes 里做一个改动");
  await s.answer(pending, false);
  s.advance(1_000);
  expect((await s.tools.execute(create)).outcome).not.toBe("succeeded");

  const failures = await Promise.all(
    [
      { action: "call", app: "github", tool: "delete_repo" },
      { action: "call", app: "dropbox", tool: "get_me" },
      { action: "call", app: "drive", tool: "get_me" },
      { action: "call", app: "github" },
      { action: "run", app: "github", tool: "get_me" },
      { action: "call", app: "github", tool: "get_me", arguments: [] },
      { action: "describe", extra: true },
    ].map((args, index) => s.tools.execute(s.call(`call:bad:${index}`, args))),
  );
  expect(failures.map((result) => [result.outcome, result.errorCode])).toEqual([
    ["failed", "APP_ACTION_UNKNOWN"],
    ["failed", "APP_ACTION_UNKNOWN"],
    ["failed", "APP_ACTION_NOT_CONNECTED"],
    ["failed", "APP_ACTION_INVALID"],
    ["failed", "APP_ACTION_INVALID"],
    ["failed", "APP_ACTION_INVALID"],
    ["failed", "APP_ACTION_INVALID"],
  ]);
  expect(s.app.calls).toEqual([]);
  expect(await s.connections.disconnect("github")).toBe(true);
  const gone = await s.tools.execute(
    s.call("call:after-disconnect", { action: "call", app: "github", tool: "get_me" }),
  );
  expect(gone.errorCode).toBe("APP_ACTION_NOT_CONNECTED");
  expect(s.app.calls).toEqual([]);
});

it("[ADR-0449] an app that is not connected brings up the connect card, and the same call goes on by itself once it is connected", async () => {
  const s = await setup();
  s.asking.drawsTheCard = true;
  const read = s.call("call:drive", { action: "call", app: "drive", tool: "get_me" });
  expect((await s.tools.execute(read)).outcome).toBe("awaiting_approval");
  const [card] = await s.approvals();
  expect(card?.display).toMatchObject({
    displayTitle: "要先连接 Drive",
    bodyPreview: "连好以后接着做刚才那件事。登录在 Drive 自己的页面上做。",
    accessAsk: { access: "app:drive", deviceId: null },
    card: { confirm: "连接 Drive" },
  });
  expect(s.app.calls).toEqual([]);
  await s.connect("drive");
  await s.answer(card, true);
  s.advance(1_000);
  const done = await s.tools.execute(read);
  expect(parsed(done)).toMatchObject({ app: "drive", isError: false });
  expect(s.app.calls).toEqual(["get_me"]);
  expect(await s.approvals()).toHaveLength(1);
});

it("[ADR-0449][reverse] a no is told once without a second card, and his own idea or an app too old to draw the card brings up none", async () => {
  const s = await setup();
  s.asking.drawsTheCard = true;
  const look = s.call("call:look", { action: "describe", app: "drive" });
  expect((await s.tools.execute(look)).outcome).toBe("awaiting_approval");
  await s.answer((await s.approvals())[0], false);
  s.advance(1_000);
  const noteOf = async (id: string) => {
    const result = await s.tools.execute(s.call(id, { action: "describe", app: "drive" }));
    expect(result.errorCode).toBe("APP_ACTION_NOT_CONNECTED");
    return String(parsed(result)["note"]);
  };
  expect(await noteOf("call:look")).toContain("用户现在不连接“Drive”");
  expect(await noteOf("call:again")).toContain("用户现在不连接“Drive”");
  s.asking.wanted = false;
  expect(await noteOf("call:own")).toContain("这件事是你自己想到的");
  Object.assign(s.asking, { wanted: true, drawsTheCard: false });
  expect(await noteOf("call:old")).toContain("请用户更新 App");
  expect(await s.approvals()).toHaveLength(1);
});

const share = {
  action: "call",
  app: "github",
  tool: "share_file",
  arguments: { file: "Budget", with: "mei@example.com" },
} as const;

const pendingOf = async (s: Awaited<ReturnType<typeof setup>>) =>
  (await s.approvals()).filter(({ status }) => status === "pending");

it("[APP-8] when the app itself wants a yes, the owner sees the app's own words on a second card and the app runs it once", async () => {
  const s = await setup({ confirms: "choice" });
  const call = s.call("call:share", share);
  expect((await s.tools.execute(call)).outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual([]);
  await s.answer((await pendingOf(s))[0], true);
  s.advance(1_000);

  expect((await s.tools.execute(call)).outcome).toBe("awaiting_approval");
  expect(s.app.calls).toEqual(["asked:Budget"]);
  const [asked, ...others] = await pendingOf(s);
  expect(others).toEqual([]);
  expect(asked?.display).toMatchObject({
    displayTitle: "Share this file?",
    bodyPreview: "Share **Budget** with mei@example.com",
  });
  await s.answer(asked, true);
  s.advance(1_000);

  const done = await s.tools.execute(call);
  expect(done.outcome).toBe("succeeded");
  expect(parsed(done)).toMatchObject({ content: [{ type: "text", text: "shared" }] });
  expect(await s.tools.execute(call)).toEqual(done);
  expect(s.app.calls).toEqual([
    "asked:Budget",
    "asked:Budget",
    "share_file:Budget:mei@example.com",
  ]);
  expect(await s.approvals()).toHaveLength(2);
});

it("[APP-8][reverse] a no to the app's own question never runs it", async () => {
  const s = await setup({ confirms: "choice" });
  const call = s.call("call:share-no", share);
  await s.tools.execute(call);
  await s.answer((await pendingOf(s))[0], true);
  s.advance(1_000);
  await s.tools.execute(call);
  await s.answer((await pendingOf(s))[0], false);
  s.advance(1_000);
  expect((await s.tools.execute(call)).outcome).not.toBe("succeeded");
  expect(s.app.calls).toEqual(["asked:Budget"]);
});

it("[APP-9][reverse] a question whose words changed after the yes is asked again instead of answered", async () => {
  const s = await setup({ confirms: "choice" });
  const call = s.call("call:share-changed", share);
  await s.tools.execute(call);
  await s.answer((await pendingOf(s))[0], true);
  s.advance(1_000);
  await s.tools.execute(call);
  await s.answer((await pendingOf(s))[0], true);
  s.advance(1_000);
  s.app.confirmationTitle.text = "Share with someone outside your company?";
  expect((await s.tools.execute(call)).outcome).toBe("awaiting_approval");
  const [again] = await pendingOf(s);
  expect(again?.display?.displayTitle).toBe("Share with someone outside your company?");
  expect(s.app.calls.some((entry) => entry.startsWith("share_file"))).toBe(false);
  await s.answer(again, true);
  s.advance(1_000);
  expect((await s.tools.execute(call)).outcome).toBe("succeeded");
});

it("[APP-10][reverse] an app that asks for more than a yes, or keeps asking after one, gets no answer and the model is told it was not done", async () => {
  const form = await setup({ confirms: "form" });
  const typed = form.call("call:share-form", share);
  await form.tools.execute(typed);
  await form.answer((await pendingOf(form))[0], true);
  form.advance(1_000);
  const refused = await form.tools.execute(typed);
  expect([refused.outcome, refused.errorCode]).toEqual(["failed", "APP_ACTION_UNSUPPORTED"]);
  expect(await pendingOf(form)).toEqual([]);

  const stubborn = await setup({ confirms: "always" });
  const call = stubborn.call("call:share-always", share);
  await stubborn.tools.execute(call);
  await stubborn.answer((await pendingOf(stubborn))[0], true);
  stubborn.advance(1_000);
  await stubborn.tools.execute(call);
  await stubborn.answer((await pendingOf(stubborn))[0], true);
  stubborn.advance(1_000);
  const given = await stubborn.tools.execute(call);
  expect([given.outcome, given.errorCode]).toEqual(["failed", "APP_ACTION_UNSUPPORTED"]);
});

it("[APP-11] an app on the older protocol still works, and is only asked once whether it speaks the newer one", async () => {
  const s = await setup({ legacy: true });
  const read = (id: string) =>
    s.tools.execute(s.call(id, { action: "call", app: "github", tool: "get_me" }));
  expect((await read("call:old-1")).outcome).toBe("succeeded");
  const probes = () => s.app.methods.filter((method) => method === "server/discover").length;
  const before = probes();
  expect((await read("call:old-2")).outcome).toBe("succeeded");
  expect(probes()).toBe(before);
});
