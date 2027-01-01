import {
  ApplicationPortError,
  ApprovalService,
  actionIntentFingerprint,
  approvalBodyPreview,
  type GatewayAuthenticationContext,
  type GatewayV2ControlPlanePort,
  type GatewayV2ReadModelPort,
  type GovernanceDependencyReadPort,
  GovernanceGatewayV2ControlPlane,
  GovernanceGatewayV2ReadModel,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  PORT_ERROR_CODES,
  type RecentAuthenticationGuardPort,
} from "@himawari-agent/application";
import {
  createAgentId,
  createDeviceId,
  createIdempotencyKey,
  createOwnerId,
  createRunId,
} from "@himawari-agent/domain";
import {
  type GatewayV2Command,
  type GatewayV2Query,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  createReferenceAdapterSet,
  InMemoryAuditLedger,
  InMemoryAuthorizationStore,
  InMemoryGovernanceMutationReceiptStore,
  ManualClock,
} from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";

const OWNER_ID = createOwnerId("owner-governance-ui");
const AGENT_ID = createAgentId("agent-governance-ui");
const RUN_ID = createRunId("run-governance-ui");
const NOW = "2026-08-28T02:00:00.000Z";
const EXPIRES_AT = "2026-08-28T03:00:00.000Z";
const AUTHENTICATION_DEVICE_ID = createDeviceId("device-governance-ui");

const AUTHENTICATION: GatewayAuthenticationContext = {
  subjectId: "owner-subject",
  ownerId: OWNER_ID,
  deviceId: AUTHENTICATION_DEVICE_ID,
  authenticatedAt: NOW,
  authenticationRef: "recent-auth-governance-ui",
};

const RECENT_AUTHENTICATION: RecentAuthenticationGuardPort = {
  async assertRecentAuthentication({ authentication, expectedAuthenticationRef }) {
    if (
      expectedAuthenticationRef !== authentication.authenticationRef ||
      !Number.isFinite(Date.parse(authentication.authenticatedAt))
    ) {
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "Recent Owner authentication evidence is required",
        { reasonCode: "RECENT_AUTH_REQUIRED" },
      );
    }
    return {
      source: "device_confirmation_key",
      externalSubjectRef: "fixture:owner-subject",
      ownerId: OWNER_ID,
      deviceId: AUTHENTICATION_DEVICE_ID,
      authenticationRef: authentication.authenticationRef,
      authenticatedAt: authentication.authenticatedAt,
      expiresAt: EXPIRES_AT,
    };
  },
};

const AUTHORITY = {
  deploymentId: "deployment-governance-ui",
  authorityEpoch: 4,
  fencingToken: 9,
} as const;

function intent(): GovernedActionIntent {
  return {
    contractVersion: "authorization.v2",
    id: "intent-governance-ui",
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threadId: "thread-governance-ui",
    runId: RUN_ID,
    actionKind: "READ",
    capabilityRef: "governed-ui-tool",
    capabilityVersion: "1.0.0",
    operation: "read",
    targets: [{ type: "workspace", ref: "/data/hermes/himawari/workspaces/验收目录" }],
    resourceRef: "workspace:governed-ui",
    resourceRefs: ["workspace:governed-ui"],
    dataClassification: "private",
    disclosure: "none",
    sideEffect: "none",
    recipients: [],
    estimatedCostMicros: 500,
    frequency: { count: 1, intervalMs: null },
    credentialOrAccessChange: false,
    idempotencyKey: createIdempotencyKey("intent-governance-ui"),
    reversible: true,
    requestedAt: NOW,
    expiresAt: EXPIRES_AT,
    modelClassification: {
      actionKind: "READ",
      suggestedRisk: "HIGH",
      reasonCode: "model-governance-ui",
    },
    deterministicFacts: [
      { code: "private_workspace_read", minimumRisk: "HIGH", source: "product" },
    ],
    finalRisk: "HIGH",
  };
}

function requestEnvelope(type: string, messageId: string) {
  return {
    schemaVersion: "gateway.v2",
    type,
    messageId,
    correlationId: "correlation-governance-ui",
    causationId: null,
    dataClassification: "private",
    risk: "high",
    authorizationRef: "authorization-governance-ui",
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    authority: AUTHORITY,
    actor: { actorType: "owner", actorId: AUTHENTICATION.subjectId },
  } as const;
}

function command(
  type: GatewayV2Command["type"],
  messageId: string,
  idempotencyKey: string,
  payload: unknown,
): GatewayV2Command {
  const parsed = gatewayV2MessageSchema.parse({
    ...requestEnvelope(type, messageId),
    kind: "command",
    idempotencyKey,
    payload,
  });
  if (parsed.kind !== "command") throw new Error("expected command");
  return parsed;
}

function query(type: GatewayV2Query["type"], messageId: string, payload: unknown): GatewayV2Query {
  const parsed = gatewayV2MessageSchema.parse({
    ...requestEnvelope(type, messageId),
    kind: "query",
    payload,
  });
  if (parsed.kind !== "query") throw new Error("expected query");
  return parsed;
}

async function fixture(
  options: {
    readonly bodyPreview?: string;
    readonly approvalChatApp?: (runId: string) => Promise<string | null>;
    readonly approvalOrigin?: (
      threadId: string,
    ) => Promise<{ readonly threadId: string; readonly threadTitle: string | null } | null>;
  } = {},
) {
  const clock = new ManualClock(NOW);
  const ids = createReferenceAdapterSet({ clock }).ids;
  const authorization = new InMemoryAuthorizationStore();
  const receipts = new InMemoryGovernanceMutationReceiptStore();
  const audit = new InMemoryAuditLedger();
  const action = intent();
  const approval: GovernedApprovalRequest = {
    id: "approval-governance-ui",
    revision: 1,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    runId: RUN_ID,
    intentId: action.id,
    intentSnapshot: action,
    semanticSnapshotHash: actionIntentFingerprint(action),
    status: "pending",
    deliveryState: "deliverable",
    requestedAt: NOW,
    expiresAt: EXPIRES_AT,
    decidedAt: null,
    grantId: null,
    finalRisk: "HIGH",
    recentAuthenticationRequired: true,
    recentAuthenticationRef: null,
    ...(options.bodyPreview === undefined
      ? {}
      : {
          display: {
            displayTitle: null,
            bodyPreview: options.bodyPreview,
            askedBecause: { kind: "no_rule_allows" as const },
            origin: null,
          },
        }),
  };
  await authorization.createApproval(approval);

  const delegateControl: GatewayV2ControlPlanePort = {
    async execute() {
      throw new Error("unexpected non-governance command");
    },
  };
  const delegateReads: GatewayV2ReadModelPort = {
    async query() {
      throw new Error("unexpected non-governance query");
    },
    async *subscribe() {},
  };
  const dependencyReads: GovernanceDependencyReadPort = {
    async trueResultRefForApproval(approvalRequestId) {
      return `result:${approvalRequestId}`;
    },
  };
  const grants = new GrantService({ store: authorization, clock, ids });
  const control = new GovernanceGatewayV2ControlPlane({
    delegate: delegateControl,
    receipts,
    authorization,
    approvalService: new ApprovalService({ store: authorization, clock }),
    grantService: grants,
    audit,
    clock,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    recentAuthentication: RECENT_AUTHENTICATION,
  });
  const reads = new GovernanceGatewayV2ReadModel({
    delegate: delegateReads,
    authorization,
    dependencies: dependencyReads,
    clock,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ...(options.approvalOrigin ? { approvalOrigin: options.approvalOrigin } : {}),
    ...(options.approvalChatApp ? { approvalChatApp: options.approvalChatApp } : {}),
  });
  return {
    clock,
    audit,
    receipts,
    approval,
    authorization,
    control,
    reads,
  };
}

describe("S4 Task 11 governance Control Center boundary", () => {
  it("acknowledges the same approval decision from another device without a second grant", async () => {
    const setup = await fixture();
    const payload = {
      approvalRequestId: setup.approval.id,
      expectedRevision: 1,
      decision: "approved" as const,
      semanticSnapshotHash: setup.approval.semanticSnapshotHash,
      recentAuthenticationRef: AUTHENTICATION.authenticationRef,
      editedPayloadRef: null,
    };
    const first = await setup.control.execute({
      authentication: AUTHENTICATION,
      command: command("approval.respond", "device-one", "device-one", payload),
    });
    const second = await setup.control.execute({
      authentication: { ...AUTHENTICATION, deviceId: createDeviceId("second-device") },
      command: command("approval.respond", "device-two", "device-two", payload),
    });
    expect(second.resultRef).toBe(first.resultRef);
    expect(await setup.authorization.listGrants(OWNER_ID, AGENT_ID)).toHaveLength(1);
  });

  it("arbitrates concurrent device approval decisions without a second grant", async () => {
    const setup = await fixture();
    const payload = {
      approvalRequestId: setup.approval.id,
      expectedRevision: 1,
      decision: "approved" as const,
      semanticSnapshotHash: setup.approval.semanticSnapshotHash,
      recentAuthenticationRef: AUTHENTICATION.authenticationRef,
      editedPayloadRef: null,
    };
    const [first, second] = await Promise.all([
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", "device-one", "device-one", payload),
      }),
      setup.control.execute({
        authentication: { ...AUTHENTICATION, deviceId: createDeviceId("second-device") },
        command: command("approval.respond", "device-two", "device-two", payload),
      }),
    ]);
    expect(second.resultRef).toBe(first.resultRef);
    expect(await setup.authorization.listGrants(OWNER_ID, AGENT_ID)).toHaveLength(1);
  });

  it("shows elapsed pending approvals as expired without claiming an Owner decision", async () => {
    const setup = await fixture();
    setup.clock.set(EXPIRES_AT);
    const detail = await setup.reads.query(
      query("approval.detail", "expired-detail", { approvalRequestId: setup.approval.id }),
    );
    expect(detail).toMatchObject({
      type: "approval.snapshot",
      payload: { status: "expired", decidedAt: null },
    });
    const pending = await setup.reads.query(
      query("approval.list", "pending-after-expiry", {
        status: "pending",
        afterCursor: null,
        limit: 100,
      }),
    );
    expect(pending).toMatchObject({ type: "collection.snapshot", payload: { itemRefs: [] } });
    const expired = await setup.reads.query(
      query("approval.list", "expired-list", { status: "expired", afterCursor: null, limit: 100 }),
    );
    expect(expired).toMatchObject({
      type: "collection.snapshot",
      payload: { itemRefs: [setup.approval.id] },
    });
    expect((await setup.authorization.getApproval(setup.approval.id))?.decidedAt).toBeNull();
  });

  it("projects the display facts frozen at request time and keeps older approvals at null", async () => {
    const setup = await fixture();
    const intent = {
      ...setup.approval.intentSnapshot,
      id: "intent-display",
      idempotencyKey: createIdempotencyKey("intent-display"),
    };
    await setup.authorization.createApproval({
      ...setup.approval,
      id: "approval-display",
      intentId: intent.id,
      intentSnapshot: intent,
      semanticSnapshotHash: actionIntentFingerprint(intent),
      display: {
        displayTitle: null,
        bodyPreview: approvalBodyPreview("rm -rf build\ncd ..\u001b[0m\u0000", 300),
        askedBecause: { kind: "no_rule_allows" },
        origin: { threadId: "thread-1", threadTitle: "周五去大阪" },
        card: {
          rows: [{ label: "发到", value: "example-pages.com" }],
          warnings: [],
          fields: [],
          confirm: "发布",
          decline: "先不发",
        },
      },
    } as typeof setup.approval);
    const shown = await setup.reads.query(
      query("approval.detail", "display-detail", { approvalRequestId: "approval-display" }),
    );
    expect(shown).toMatchObject({
      payload: {
        display: {
          displayTitle: null,
          bodyPreview: "rm -rf build\ncd ..\uFFFD[0m\uFFFD",
          askedBecause: { kind: "no_rule_allows", ruleId: null, ruleText: null },
          origin: { threadId: "thread-1", threadTitle: "周五去大阪" },
          card: {
            rows: [{ label: "发到", value: "example-pages.com" }],
            warnings: [],
            fields: [],
            confirm: "发布",
            decline: "先不发",
          },
        },
      },
    });
    const legacy = await setup.reads.query(
      query("approval.detail", "legacy-detail", { approvalRequestId: setup.approval.id }),
    );
    expect(legacy).toMatchObject({ payload: { display: null } });
  });

  it("[ADR-0398] pays only for the purchase shown: an answer without it, or naming another shop or amount, approves nothing", async () => {
    const setup = await fixture();
    const intent = {
      ...setup.approval.intentSnapshot,
      id: "intent-purchase",
      idempotencyKey: createIdempotencyKey("intent-purchase"),
    };
    const purchase = {
      site: "mame.example",
      page: "https://mame.example/checkout",
      shop: "豆の店",
      items: [{ what: "中焙咖啡豆 200 g，2 包", quote: "中煎り 200g × 2" }],
      total: "¥3,480",
      paidWith: "Visa 末尾 4242",
    };
    const semanticSnapshotHash = actionIntentFingerprint(intent);
    await setup.authorization.createApproval({
      ...setup.approval,
      id: "approval-purchase",
      intentId: intent.id,
      intentSnapshot: intent,
      semanticSnapshotHash,
      display: {
        displayTitle: "付给 豆の店 ¥3,480？",
        bodyPreview: null,
        askedBecause: { kind: "no_rule_allows" },
        origin: null,
        purchase,
      },
    } as typeof setup.approval);
    const shown = await setup.reads.query(
      query("approval.detail", "purchase-detail", { approvalRequestId: "approval-purchase" }),
    );
    expect(shown).toMatchObject({ payload: { display: { purchase } } });
    const answer = (name: string, signed: Record<string, unknown>) =>
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", `command-${name}`, `idem-${name}`, {
          approvalRequestId: "approval-purchase",
          expectedRevision: 1,
          decision: "approved",
          semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: AUTHENTICATION.authenticationRef,
          ...signed,
        }),
      });
    for (const [name, signed] of Object.entries({
      unsaid: {},
      nothing: { purchase: null },
      amount: { purchase: { ...purchase, total: "¥3,481" } },
      shop: { purchase: { ...purchase, site: "evil.example" } },
    }))
      await expect(answer(name, signed)).rejects.toMatchObject({
        code: PORT_ERROR_CODES.NOT_AUTHORITATIVE,
      });
    expect(await setup.authorization.getApproval("approval-purchase")).toMatchObject({
      status: "pending",
      grantId: null,
    });
    await answer("same", { purchase });
    expect(await setup.authorization.getApproval("approval-purchase")).toMatchObject({
      status: "approved",
    });
  });

  it("[ADR-0446] keeps the files the owner left out of a deletion, and another device naming different files is told so", async () => {
    const setup = await fixture();
    const intent = {
      ...setup.approval.intentSnapshot,
      id: "intent-files",
      idempotencyKey: createIdempotencyKey("intent-files"),
      targets: [
        ...setup.approval.intentSnapshot.targets,
        { type: "owner-file", ref: "trip.html" },
        { type: "owner-file", ref: "menu.html" },
      ],
    };
    const semanticSnapshotHash = actionIntentFingerprint(intent);
    await setup.authorization.createApproval({
      ...setup.approval,
      id: "approval-files",
      intentId: intent.id,
      intentSnapshot: intent,
      semanticSnapshotHash,
    } as typeof setup.approval);
    const answer = (name: string, keptFiles?: readonly string[]) =>
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", `command-${name}`, `idem-${name}`, {
          approvalRequestId: "approval-files",
          expectedRevision: 1,
          decision: "approved",
          semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: AUTHENTICATION.authenticationRef,
          ...(keptFiles ? { keptFiles } : {}),
        }),
      });
    await expect(answer("stranger", ["other.html"])).rejects.toMatchObject({
      code: PORT_ERROR_CODES.INVALID_OPERATION,
    });
    const first = await answer("phone", ["menu.html"]);
    expect(await setup.authorization.getApproval("approval-files")).toMatchObject({
      status: "approved",
      keptFiles: ["menu.html"],
    });
    expect((await answer("tablet", ["menu.html"])).resultRef).toBe(first.resultRef);
    await expect(answer("mac")).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
  });

  it("[ADR-0285] shows an approval asked from a subthread as coming from the main conversation with its task and subthread named, and leaves other threads as frozen", async () => {
    const setup = await fixture({
      approvalOrigin: async (threadId) =>
        threadId === "thread-governance-ui"
          ? { threadId: "main", threadTitle: "和她的对话", task: "找牙医", subthread: "查价格" }
          : null,
      approvalChatApp: async (runId) => (runId === RUN_ID ? "LINE" : null),
    });
    const frozen = { threadId: "thread-governance-ui", threadTitle: "查航班" };
    const create = async (id: string, threadId: string) => {
      const intent = {
        ...setup.approval.intentSnapshot,
        id: `intent-${id}`,
        threadId,
        idempotencyKey: createIdempotencyKey(`intent-${id}`),
      };
      await setup.authorization.createApproval({
        ...setup.approval,
        id,
        intentId: intent.id,
        intentSnapshot: intent,
        semanticSnapshotHash: actionIntentFingerprint(intent),
        display: {
          displayTitle: null,
          bodyPreview: null,
          askedBecause: { kind: "no_rule_allows" },
          origin: { ...frozen, threadId },
        },
      } as typeof setup.approval);
      return setup.reads.query(query("approval.detail", `${id}-detail`, { approvalRequestId: id }));
    };
    expect(await create("approval-subthread", "thread-governance-ui")).toMatchObject({
      payload: {
        display: {
          origin: {
            threadId: "main",
            threadTitle: "和她的对话",
            task: "找牙医",
            subthread: "查价格",
            chatApp: "LINE",
          },
        },
      },
    });
    expect(await create("approval-own-thread", "thread-other")).toMatchObject({
      payload: {
        display: {
          origin: { threadId: "thread-other", threadTitle: "查航班", task: null, subthread: null },
        },
      },
    });
  });

  it("[ADR-0381] records that the owner opens the site themselves as a no, only on a card waiting for the Mac", async () => {
    const setup = await fixture();
    const intent = {
      ...setup.approval.intentSnapshot,
      id: "intent-mac-away",
      idempotencyKey: createIdempotencyKey("intent-mac-away"),
    };
    const semanticSnapshotHash = actionIntentFingerprint(intent);
    await setup.authorization.createApproval({
      ...setup.approval,
      id: "approval-mac-away",
      intentId: intent.id,
      intentSnapshot: intent,
      semanticSnapshotHash,
      display: {
        displayTitle: "这个网站要用你的 Mac，但它现在没连着",
        bodyPreview: null,
        askedBecause: { kind: "no_rule_allows" },
        origin: null,
        macChrome: {
          state: "away",
          site: "sora-air.example",
          url: "https://sora-air.example/",
          task: "查票",
          standingTitle: "用你 Mac 的 Chrome 打开 sora-air.example",
        },
      },
    } as typeof setup.approval);
    expect(
      await setup.reads.query(
        query("approval.detail", "mac-away-detail", { approvalRequestId: "approval-mac-away" }),
      ),
    ).toMatchObject({
      payload: {
        display: {
          macChrome: { state: "away", site: "sora-air.example", url: "https://sora-air.example/" },
        },
      },
    });
    const opens = (id: string, approvalRequestId: string, hash: string) =>
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", id, id, {
          approvalRequestId,
          expectedRevision: 1,
          decision: "owner_opens",
          semanticSnapshotHash: hash,
          editedPayloadRef: null,
          recentAuthenticationRef: null,
        }),
      });
    await opens("open-myself", "approval-mac-away", semanticSnapshotHash);
    expect(await setup.authorization.getApproval("approval-mac-away")).toMatchObject({
      status: "denied",
      grantId: null,
      ownerOpens: true,
    });
    await expect(
      opens("open-other", setup.approval.id, setup.approval.semanticSnapshotHash),
    ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
    expect(await setup.authorization.getApproval(setup.approval.id)).toMatchObject({
      status: "pending",
    });
  });

  it("projects frozen Approval truth, then resolves it with revision and idempotency", async () => {
    const setup = await fixture();
    const approvalBefore = await setup.reads.query(
      query("approval.detail", "query-approval-before", {
        approvalRequestId: setup.approval.id,
      }),
    );
    expect(approvalBefore).toMatchObject({
      type: "approval.snapshot",
      dataClassification: "private",
      risk: "high",
      payload: {
        revision: 1,
        status: "pending",
        semanticSnapshotHash: setup.approval.semanticSnapshotHash,
        recentAuthenticationRequired: true,
        trueResultRef: `result:${setup.approval.id}`,
        display: null,
        intent: {
          capabilityRef: "governed-ui-tool",
          resourceRefs: ["workspace:governed-ui"],
          targetRefs: ["/data/hermes/himawari/workspaces/验收目录"],
          deterministicFactCodes: ["private_workspace_read"],
        },
      },
    });

    const approve = command("approval.respond", "command-approve", "idem-approve", {
      approvalRequestId: setup.approval.id,
      expectedRevision: 1,
      decision: "approved",
      semanticSnapshotHash: setup.approval.semanticSnapshotHash,
      editedPayloadRef: null,
      recentAuthenticationRef: AUTHENTICATION.authenticationRef,
    });
    await expect(
      setup.control.execute({ authentication: AUTHENTICATION, command: approve }),
    ).resolves.toEqual({ resultRef: `approval:${setup.approval.id}:revision-2`, replayed: false });
    await expect(
      setup.control.execute({ authentication: AUTHENTICATION, command: approve }),
    ).resolves.toEqual({ resultRef: `approval:${setup.approval.id}:revision-2`, replayed: true });

    const resolved = await setup.authorization.getApproval(setup.approval.id);
    expect(resolved).toMatchObject({
      status: "approved",
      revision: 2,
      recentAuthenticationRef: AUTHENTICATION.authenticationRef,
    });
    if (!resolved?.grantId) throw new Error("expected Grant");
  });

  it("rejects changed idempotency semantics and mismatched recent authentication", async () => {
    const setup = await fixture();
    await expect(
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", "command-wrong-auth", "idem-wrong-auth", {
          approvalRequestId: setup.approval.id,
          expectedRevision: 1,
          decision: "approved",
          semanticSnapshotHash: setup.approval.semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: "recent-auth-other-session",
        }),
      }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });

    const respond = (messageId: string, decision: "approved" | "denied") =>
      command("approval.respond", messageId, "idem-shared", {
        approvalRequestId: setup.approval.id,
        expectedRevision: 1,
        decision,
        semanticSnapshotHash: setup.approval.semanticSnapshotHash,
        editedPayloadRef: null,
        recentAuthenticationRef: AUTHENTICATION.authenticationRef,
      });
    await setup.control.execute({
      authentication: AUTHENTICATION,
      command: respond("command-respond-first", "denied"),
    });
    await expect(
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: respond("command-respond-changed", "approved"),
      }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.CONFLICT });
  });

  it("refuses an approval that needs the owner present when it arrives without a confirmation, but lets a denial through", async () => {
    const setup = await fixture();
    const unconfirmed = (decision: "approved" | "denied", suffix: string) =>
      setup.control.execute({
        authentication: AUTHENTICATION,
        command: command("approval.respond", `command-${suffix}`, `idem-${suffix}`, {
          approvalRequestId: setup.approval.id,
          expectedRevision: 1,
          decision,
          semanticSnapshotHash: setup.approval.semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: null,
        }),
      });
    await expect(unconfirmed("approved", "no-face")).rejects.toMatchObject({
      code: PORT_ERROR_CODES.NOT_AUTHORITATIVE,
    });
    expect((await unconfirmed("denied", "deny-no-face")).resultRef).toBeTruthy();
  });

  it("does not authorize a critical approval from a matching ref without valid freshness evidence", async () => {
    const setup = await fixture();
    const invalidAuthentication: GatewayAuthenticationContext = {
      ...AUTHENTICATION,
      authenticatedAt: "not-a-date",
    };
    const approve = command(
      "approval.respond",
      "command-invalid-auth-time",
      "idem-invalid-auth-time",
      {
        approvalRequestId: setup.approval.id,
        expectedRevision: 1,
        decision: "approved",
        semanticSnapshotHash: setup.approval.semanticSnapshotHash,
        editedPayloadRef: null,
        recentAuthenticationRef: invalidAuthentication.authenticationRef,
      },
    );

    await expect(
      setup.control.execute({ authentication: invalidAuthentication, command: approve }),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
  });
});

describe("governance recovery and read boundaries", () => {
  async function execute(setup: Awaited<ReturnType<typeof fixture>>, value: GatewayV2Command) {
    return setup.control.execute({ authentication: AUTHENTICATION, command: value });
  }
  async function interruptAfterMutation(
    setup: Awaited<ReturnType<typeof fixture>>,
    value: GatewayV2Command,
  ) {
    vi.spyOn(setup.audit, "append").mockRejectedValueOnce(
      new Error("audit temporarily unavailable"),
    );
    await expect(execute(setup, value)).rejects.toThrow("audit temporarily unavailable");
    const receipt = await setup.receipts.get(OWNER_ID, AGENT_ID, value.idempotencyKey);
    expect(receipt).toMatchObject({ phase: "executing", resultRef: null });
    const result = await execute(setup, value);
    expect(result.replayed).toBe(true);
    expect(await execute(setup, value)).toEqual(result);
    expect(await setup.receipts.get(OWNER_ID, AGENT_ID, value.idempotencyKey)).toMatchObject({
      phase: "completed",
      resultRef: result.resultRef,
    });
    return result;
  }
  it.each(["approved", "denied"] as const)(
    "recovers a committed %s approval without creating a second grant",
    async (decision) => {
      const setup = await fixture();
      await interruptAfterMutation(
        setup,
        command("approval.respond", "approval-recover", "approval-recover", {
          approvalRequestId: setup.approval.id,
          expectedRevision: 1,
          decision,
          semanticSnapshotHash: setup.approval.semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: AUTHENTICATION.authenticationRef,
        }),
      );
      const grants = await setup.authorization.listGrants(OWNER_ID, AGENT_ID);
      expect(grants).toHaveLength(decision === "approved" ? 1 : 0);
      expect(await setup.authorization.getApproval(setup.approval.id)).toMatchObject({
        revision: 2,
        status: decision,
      });
    },
  );
  it("paginates a stable approval list and rejects an unknown cursor", async () => {
    const setup = await fixture();
    const otherIntent = {
      ...setup.approval.intentSnapshot,
      id: "intent-z",
      idempotencyKey: createIdempotencyKey("intent-z"),
    };
    await setup.authorization.createApproval({
      ...setup.approval,
      id: "approval-z",
      intentId: otherIntent.id,
      intentSnapshot: otherIntent,
      semanticSnapshotHash: actionIntentFingerprint(otherIntent),
    });
    expect(
      await setup.reads.query(
        query("approval.list", "page-one", { status: null, afterCursor: null, limit: 1 }),
      ),
    ).toMatchObject({ payload: { itemRefs: [setup.approval.id], nextCursor: setup.approval.id } });
    expect(
      await setup.reads.query(
        query("approval.list", "page-two", {
          status: null,
          afterCursor: setup.approval.id,
          limit: 1,
        }),
      ),
    ).toMatchObject({ payload: { itemRefs: ["approval-z"], nextCursor: null } });
    await expect(
      setup.reads.query(
        query("approval.list", "page-invalid", { status: null, afterCursor: "missing", limit: 1 }),
      ),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_FOUND });
  });
  it("reports a missing approval without fabricating a snapshot", async () => {
    const setup = await fixture();
    await expect(
      setup.reads.query(query("approval.detail", "missing", { approvalRequestId: "missing" })),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_FOUND });
  });
  it("rejects edited approval content instead of approving an unfrozen intent", async () => {
    const setup = await fixture();
    await expect(
      execute(
        setup,
        command("approval.respond", "edited-approval", "edited-approval", {
          approvalRequestId: setup.approval.id,
          expectedRevision: 1,
          decision: "approved",
          semanticSnapshotHash: setup.approval.semanticSnapshotHash,
          editedPayloadRef: "edited-content",
          recentAuthenticationRef: AUTHENTICATION.authenticationRef,
        }),
      ),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.INVALID_OPERATION });
    expect(await setup.authorization.getApproval(setup.approval.id)).toMatchObject({
      status: "pending",
      revision: 1,
    });
    expect(await setup.authorization.listGrants(OWNER_ID, AGENT_ID)).toEqual([]);
  });
});
