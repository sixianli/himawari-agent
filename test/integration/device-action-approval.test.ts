import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  DEVICE_ACTION_REGISTRY,
  type DeviceAbilityChoice,
  type DeviceActionIntent,
  deviceAbilityKey,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import { productionDeviceActionAuthorization } from "../../apps/agent-service/src/production-device-action-authorization.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const DEADLINE = new Date(Date.parse(T1) + 600_000).toISOString();
const DEVICE_ID = "dev_approvalfixture0000000";

async function setup(holdSeconds?: number) {
  const resource = await openRepository();
  const { repository } = resource;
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
  const store = repository.authorizationStore();
  let now = T1;
  const clock = { now: () => now };
  const advance = (milliseconds: number) => {
    now = new Date(Date.parse(now) + milliseconds).toISOString();
  };
  let sequence = 0;
  const ids = { next: (scope: string) => `${scope}:device:${++sequence}` };
  const registry = productionToolActionRegistry();
  const externalContent = new ContextExternalContent({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: repository,
    source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const allowances = new OwnerAllowances({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: repository,
    store,
    authority: () => SERVICE_AUTHORITY.lease,
    clock,
  });
  const ownerScope = new OwnerScopeAuthorization({
    externalContent,
    allowances,
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority: () => SERVICE_AUTHORITY.lease,
    source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
    registry,
    ledger: repository.actionLedger(),
    ...(holdSeconds === undefined ? {} : { hold: { seconds: async () => holdSeconds } }),
    clock,
    ids,
    intentLifetimeMs: 600_000,
  });
  const authorization = productionDeviceActionAuthorization({ ownerScope, registry });
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const respond = async (
    pending: GovernedApprovalRequest,
    decision: "approved" | "denied",
    recentAuthenticationRef: string | null = null,
  ) => {
    const intent = pending.intentSnapshot as GovernedActionIntent;
    const grant =
      decision === "approved"
        ? new GrantService({ store, clock, ids }).create({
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
          })
        : undefined;
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response:
        decision === "approved" && grant
          ? { decision, grant, recentAuthenticationRef }
          : { decision: "denied" },
    } as never);
  };
  const setRunStatus = (status: string) => {
    const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    handle.prepare("UPDATE runs SET status = ? WHERE id = ?").run(status, RUN_ID);
    handle.close();
  };
  const startedByOutsideEvent = () => {
    const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    handle
      .prepare(
        "UPDATE triggers SET source_type = 'external_event' WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)",
      )
      .run(RUN_ID);
    handle.close();
  };
  const ledger = (id: string) =>
    repository.actionLedger().get({ ownerId: OWNER_ID, agentId: AGENT_ID, id });
  const ability = { deviceId: DEVICE_ID, action: "calendar.event.create" };
  const addDevice = () => {
    const handle = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    handle
      .prepare(
        `INSERT INTO paired_devices (id, owner_id, agent_id, revision, kind, name, release_channel,
           device_public_key, confirm_public_key, status, supported_actions, paired_at, last_seen_at)
         VALUES (?, ?, ?, 0, 'iphone', 'iPhone', 'direct', 'device-key', 'confirm-key', 'pending',
           '[]', ?, ?)`,
      )
      .run(DEVICE_ID, OWNER_ID, AGENT_ID, T1, T1);
    handle.close();
  };
  const choose = async (choice: DeviceAbilityChoice, action = ability.action) => {
    const { record } = await repository.deviceActions().writeAbilityChoice({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      deviceId: DEVICE_ID,
      action,
      choice,
      now,
    });
    return {
      choice: choice as "do" | "ask",
      key: deviceAbilityKey(record),
      revision: record.revision,
    };
  };
  const withdraw = (id: string) =>
    repository.actionLedger().withdraw({ ownerId: OWNER_ID, agentId: AGENT_ID, id, at: now });
  return {
    authorization,
    ledger,
    withdraw,
    ability,
    addDevice,
    choose,
    advance,
    allowances,
    externalContent,
    setRunStatus,
    startedByOutsideEvent,
    approvals,
    respond,
    grants: () => store.listGrants(OWNER_ID, AGENT_ID),
    close: async () => {
      await repository.close();
      await rm(resource.stateRoot, { recursive: true, force: true });
    },
  };
}

function intent(overrides: Partial<DeviceActionIntent> = {}): DeviceActionIntent {
  return {
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    actionId: "action:1",
    runId: RUN_ID,
    toolCallId: "call:device-1",
    deviceId: DEVICE_ID,
    deviceKind: "iphone",
    action: "calendar.event.create",
    schemaVersion: 1,
    arguments: { title: "交周报" },
    actionKind: "CREATE_OR_UPDATE",
    risk: "MEDIUM",
    target: { type: "calendar", ref: "calendar:default" },
    disclosure: "none",
    reversible: true,
    undoable: true,
    alwaysAsk: false,
    firstUse: null,
    ownerPresence: false,
    ownerChoice: null,
    card: null,
    title: { "zh-CN": "添加日程", en: "Add event", ja: "予定を追加" },
    detail: { "zh-CN": "交周报", en: "Weekly report", ja: "週報" },
    dataClassification: "private",
    requestedAt: T1,
    expiresAt: DEADLINE,
    ...overrides,
  } as DeviceActionIntent;
}

const ASKED = {} as const;

it("[ADR-0257] lets an ordinary device action run on the built-in preauthorization and records it", async () => {
  const s = await setup();
  try {
    expect(await s.authorization.authorize(intent())).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
    expect(await s.approvals()).toEqual([expect.objectContaining({ status: "approved" })]);
  } finally {
    await s.close();
  }
});

it("[ADR-0285] asks before a device action that sends something to named people or deletes something, even when nothing outside was read", async () => {
  const s = await setup();
  try {
    for (const [toolCallId, overrides] of [
      ["call:device-send", { disclosure: "named_recipients" }],
      ["call:device-delete", { actionKind: "DELETE" }],
    ] as const)
      expect(
        await s.authorization.authorize(intent({ toolCallId, ...overrides })),
        toolCallId,
      ).toMatchObject({ decision: "approval" });
    expect((await s.approvals()).map(({ status }) => status)).toEqual(["pending", "pending"]);
  } finally {
    await s.close();
  }
});

it("[ADR-0399] the card for a Mac app names the app and what will be done in it, and says which Mac may put it on its own list, while no other device card offers that", async () => {
  const s = await setup();
  try {
    const args = {
      bundleId: "com.example.sheets",
      app: "表格",
      task: "打开“家庭账本”，改 10 月房租那一格。不发给任何人。",
    };
    const allow = DEVICE_ACTION_REGISTRY.get("mac_app.allow");
    if (!allow) throw new Error("mac_app.allow is not registered");
    await s.authorization.authorize(
      intent({
        action: allow.name,
        arguments: args,
        actionKind: allow.actionKind,
        reversible: allow.reversible,
        target: null,
        title: allow.title,
        detail: allow.detail(args, { target: null, localTime: String }),
        card: allow.card?.(args) ?? null,
      }),
    );
    await s.authorization.authorize(
      intent({ toolCallId: "call:device-delete", actionKind: "DELETE", card: null }),
    );
    const displays = (await s.approvals()).map(({ display }) => display);
    expect(displays.find((display) => display?.macApp)).toMatchObject({
      displayTitle: "要用你 Mac 上的 表格",
      bodyPreview: args.task,
      macApp: { deviceId: DEVICE_ID, bundleId: args.bundleId, name: args.app },
    });
    expect(displays.filter((display) => display?.macApp)).toHaveLength(1);
    expect(displays).toHaveLength(2);
  } finally {
    await s.close();
  }
});

it("[ADR-0450] a device card keeps what the owner wrote even when it looks like code or a number", async () => {
  const s = await setup();
  const written = '把 {"a": 1} 改成 2f1c8a309b7d4e558c110a6f3d2b7e90';
  try {
    await s.authorization.authorize(
      intent({
        actionKind: "DELETE",
        detail: { "zh-CN": written, en: written, ja: written },
      }),
    );
    expect((await s.approvals())[0]?.display?.bodyPreview).toBe(written);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] asks the owner through the unified approval once outside content is in the run, and runs only after approval", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    const asked = await s.authorization.authorize(intent(ASKED));
    const [pending] = await s.approvals();
    expect(asked).toEqual({ decision: "approval", approvalId: pending?.id });
    expect(pending).toMatchObject({
      status: "pending",
      display: { displayTitle: "添加日程" },
      recentAuthenticationRequired: false,
    });
    expect(
      (pending?.intentSnapshot as GovernedActionIntent).targets.map(({ type }) => type),
    ).toEqual(expect.arrayContaining(["device", "device-action", "calendar"]));
    expect(await s.authorization.resolve?.(pending?.id ?? "")).toEqual({ decision: "pending" });
    if (!pending) throw new Error("approval expected");
    await s.respond(pending, "approved");
    expect(await s.grants()).toEqual([expect.objectContaining({ uses: 0, maxUses: 1 })]);
    expect(await s.authorization.resolve?.(pending.id)).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
    expect(await s.grants()).toEqual([expect.objectContaining({ uses: 1, maxUses: 1 })]);
    expect(await s.authorization.resolve?.(pending.id)).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
    expect(await s.grants()).toEqual([expect.objectContaining({ uses: 1, maxUses: 1 })]);
    expect(await s.authorization.authorize(intent(ASKED))).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
    expect(await s.grants()).toEqual([expect.objectContaining({ uses: 1, maxUses: 1 })]);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] turns an owner denial into a refusal and never lets an unknown approval run", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    await s.authorization.authorize(intent(ASKED));
    const [pending] = await s.approvals();
    if (!pending) throw new Error("approval expected");
    await s.respond(pending, "denied");
    expect(await s.authorization.resolve?.(pending.id)).toEqual({
      decision: "deny",
      reasonCode: "owner_denied",
    });
    expect(await s.authorization.resolve?.("approval:not-ours")).toEqual({
      decision: "deny",
      reasonCode: "authorization_denied",
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0257] needs a recent owner authentication for an owner-presence action and reports it once given", async () => {
  const s = await setup();
  try {
    await s.authorization.authorize(intent({ ownerPresence: true, toolCallId: "call:device-2" }));
    const [pending] = await s.approvals();
    expect(pending).toMatchObject({ status: "pending", recentAuthenticationRequired: true });
    if (!pending) throw new Error("approval expected");
    await s.respond(pending, "approved", "recent-auth:1");
    expect(await s.authorization.resolve?.(pending.id)).toEqual({
      decision: "allow",
      ownerPresent: true,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0285] asks the owner before a calendar write that an outside email led to, instead of refusing it", async () => {
  const s = await setup();
  try {
    s.startedByOutsideEvent();
    expect(await s.authorization.authorize(intent({ toolCallId: "call:device-3" }))).toMatchObject({
      decision: "approval",
    });
    const [pending] = await s.approvals();
    expect(pending).toMatchObject({ status: "pending", display: { displayTitle: "添加日程" } });
    expect(
      (pending?.intentSnapshot as GovernedActionIntent).deterministicFacts.map(({ code }) => code),
    ).toEqual(["context_external_content", "run_source_external_event"]);
    expect((await s.externalContent.read(RUN_ID)).map(({ origin }) => origin)).toEqual([
      expect.stringMatching(/^external_event:/u),
    ]);
  } finally {
    await s.close();
  }
});

it("[ADR-0257] still lets an approval given after the run completed drive the action, but not after the run failed", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    await s.authorization.authorize(intent(ASKED));
    const [pending] = await s.approvals();
    if (!pending) throw new Error("approval expected");
    s.setRunStatus("completed");
    await s.respond(pending, "approved");
    expect(await s.authorization.resolve?.(pending.id)).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
  } finally {
    await s.close();
  }
  const failed = await setup();
  try {
    await failed.externalContent.mark(RUN_ID, "perception_read");
    await failed.authorization.authorize(intent(ASKED));
    const [pending] = await failed.approvals();
    if (!pending) throw new Error("approval expected");
    failed.setRunStatus("failed");
    await expect(failed.respond(pending, "approved")).rejects.toThrow(/terminal Run/);
    expect(await failed.authorization.resolve?.(pending.id)).toEqual({ decision: "pending" });
  } finally {
    await failed.close();
  }
});

it("[ADR-0257] records an irreversible device action as irreversible in the approval snapshot", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    await s.authorization.authorize(
      intent({ ...ASKED, reversible: false, toolCallId: "call:device-5", ownerPresence: true }),
    );
    const [pending] = await s.approvals();
    expect(pending?.intentSnapshot as GovernedActionIntent).toMatchObject({
      sideEffect: "irreversible",
      reversible: false,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0285] after an outside email, a yes for this task lets the next calendar write in the same conversation go ahead, but a yes from now on does not", async () => {
  const s = await setup();
  try {
    s.startedByOutsideEvent();
    await s.authorization.authorize(intent({ toolCallId: "call:device-a" }));
    const [first] = await s.approvals();
    if (!first) throw new Error("approval expected");
    await s.respond(first, "approved");
    await s.allowances.set({ approvalRequestId: first.id, allowFor: "always", days: null });
    expect(
      await s.authorization.authorize(
        intent({ toolCallId: "call:device-b", arguments: { title: "交月报" } }),
      ),
    ).toMatchObject({ decision: "approval" });
    const second = (await s.approvals()).find(
      ({ id, status }) => id !== first.id && status === "pending",
    );
    if (!second) throw new Error("approval expected");
    await s.respond(second, "approved");
    await s.allowances.set({ approvalRequestId: second.id, allowFor: "this_task", days: null });
    const allowed = await s.authorization.authorize(
      intent({ toolCallId: "call:device-c", arguments: { title: "交年报" } }),
    );
    expect(allowed).toMatchObject({ decision: "allow" });
    expect((await s.approvals()).filter(({ status }) => status === "pending")).toEqual([]);
    expect((await s.allowances.list()).map(({ allowFor, title }) => [allowFor, title])).toEqual(
      expect.arrayContaining([
        ["always", "添加日程"],
        ["this_task", "添加日程"],
      ]),
    );
  } finally {
    await s.close();
  }
});

it("[ADR-0322] a device action approved later is written down as asked, then started by the owner's yes, with its own way to undo", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    await s.authorization.authorize(intent(ASKED));
    await s.authorization.authorize(
      intent({ ...ASKED, reversible: false, toolCallId: "call:device-gone", actionId: "action:2" }),
    );
    const pending = await s.approvals();
    const reversible = pending.find(
      ({ intentSnapshot }) => (intentSnapshot as GovernedActionIntent).reversible,
    );
    const gone = pending.find(
      ({ intentSnapshot }) => !(intentSnapshot as GovernedActionIntent).reversible,
    );
    if (!reversible || !gone) throw new Error("approvals expected");
    expect(await s.ledger(reversible.intentId)).toMatchObject({
      state: "asked",
      undo: "program",
      title: "添加日程",
    });
    expect(await s.ledger(gone.intentId)).toMatchObject({ state: "asked", undo: "none" });
    await s.respond(reversible, "approved");
    await s.authorization.resolve?.(reversible.id);
    expect(await s.ledger(reversible.intentId)).toMatchObject({
      state: "started",
      basis: "approved",
      basisRef: reversible.id,
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] a device action the device can reverse but the program cannot is written down as one to try to undo, not a one-tap undo", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    await s.authorization.authorize(intent({ ...ASKED, undoable: false }));
    const [pending] = await s.approvals();
    if (!pending) throw new Error("approval expected");
    expect(await s.ledger(pending.intentId)).toMatchObject({ state: "asked", undo: "assisted" });
  } finally {
    await s.close();
  }
});

it("[ADR-0322] an irreversible device action approved by the owner waits out the hold window, and taking it back inside the window stops it", async () => {
  const s = await setup(10);
  try {
    await s.externalContent.mark(RUN_ID, "perception_read");
    for (const toolCallId of ["call:device-held", "call:device-taken-back"])
      await s.authorization.authorize(
        intent({ ...ASKED, reversible: false, toolCallId, actionId: toolCallId }),
      );
    const pending = await s.approvals();
    expect(pending).toHaveLength(2);
    for (const approval of pending) await s.respond(approval, "approved");
    const [first, second] = pending;
    if (!first || !second) throw new Error("approvals expected");
    expect(await s.authorization.resolve?.(first.id)).toEqual({ decision: "pending" });
    expect(await s.authorization.resolve?.(second.id)).toEqual({ decision: "pending" });
    expect(await s.withdraw(second.intentId)).toMatchObject({
      state: "not_done",
      errorCode: "OWNER_WITHDREW",
    });
    s.advance(10_000);
    expect(await s.authorization.resolve?.(first.id)).toEqual({
      decision: "allow",
      ownerPresent: false,
    });
    expect(await s.authorization.resolve?.(second.id)).toEqual({
      decision: "deny",
      reasonCode: "owner_denied",
    });
  } finally {
    await s.close();
  }
});

it("[ADR 0370] an ability set to ask first asks even for what never asked before, and the card says the owner set it that way", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const write = await s.choose("ask");
    const read = await s.choose("ask", "home.read");
    for (const [toolCallId, overrides] of [
      ["call:ask-write", { ownerChoice: write }],
      ["call:ask-read", { ownerChoice: read, action: "home.read", actionKind: "READ" }],
    ] as const)
      expect(
        await s.authorization.authorize(intent({ toolCallId, ...overrides })),
        toolCallId,
      ).toMatchObject({ decision: "approval" });
    const waiting = await s.approvals();
    expect(waiting.map(({ status }) => status)).toEqual(["pending", "pending"]);
    for (const { display } of waiting)
      expect(display?.askedBecause).toMatchObject({ ruleText: "你把“添加日程”设成了先问我" });
    expect(await s.authorization.authorize(intent({ toolCallId: "call:unset" }))).toMatchObject({
      decision: "allow",
    });
  } finally {
    await s.close();
  }
});

it("[ADR 0370] an ability set to do it directly runs without a card, even one the built-in rules would ask about", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const lights = { reversible: false, undoable: false } as const;
    expect(
      await s.authorization.authorize(intent({ toolCallId: "call:do-before", ...lights })),
    ).toMatchObject({ decision: "approval" });
    const ownerChoice = await s.choose("do");
    expect(
      await s.authorization.authorize(intent({ toolCallId: "call:do-1", ownerChoice, ...lights })),
    ).toEqual({ decision: "allow", ownerPresent: false });
    expect((await s.approvals()).filter(({ status }) => status === "pending")).toHaveLength(1);
  } finally {
    await s.close();
  }
});

it("[ADR 0370] doing it directly still asks after outside content, for a delete, for sending to people and for owner presence", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("do");
    for (const [toolCallId, overrides] of [
      ["call:do-delete", { actionKind: "DELETE" }],
      ["call:do-send", { disclosure: "named_recipients" }],
      ["call:do-presence", { ownerPresence: true }],
    ] as const)
      expect(
        await s.authorization.authorize(intent({ toolCallId, ownerChoice, ...overrides })),
        toolCallId,
      ).toMatchObject({ decision: "approval" });
    await s.externalContent.mark(RUN_ID, "perception_read");
    expect(
      await s.authorization.authorize(intent({ toolCallId: "call:do-outside", ownerChoice })),
    ).toMatchObject({ decision: "approval" });
  } finally {
    await s.close();
  }
});

it("[FILES] overwriting a file or opening a view-only folder asks every time, even when the owner chose to do it directly, and the yes never lasts", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("do", "files.find");
    const file = { action: "files.save", target: { type: "folderId", ref: "folder-1" } };
    expect(
      await s.authorization.authorize(
        intent({
          ...file,
          toolCallId: "call:save",
          alwaysAsk: false,
          ownerChoice: { ...ownerChoice },
        }),
      ),
    ).toMatchObject({ decision: "allow" });
    for (const toolCallId of ["call:replace-1", "call:replace-2"]) {
      expect(
        await s.authorization.authorize(
          intent({ ...file, toolCallId, alwaysAsk: true, ownerChoice: { ...ownerChoice } }),
        ),
      ).toMatchObject({ decision: "approval" });
      const pending = (await s.approvals()).find(({ status }) => status === "pending");
      if (!pending) throw new Error("no approval was raised");
      expect(pending.recentAuthenticationRequired).toBe(false);
      await s.respond(pending, "approved");
    }
  } finally {
    await s.close();
  }
});

it("[ADR 0370] a permission taken from an answer the owner has since changed is refused instead of used", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("do");
    await s.choose("ask");
    await expect(
      s.authorization.authorize(intent({ toolCallId: "call:stale", ownerChoice })),
    ).rejects.toThrow("Owner policy revoked or changed");
  } finally {
    await s.close();
  }
});

it("[ADR 0370] saying from now on on a card answers for the whole ability, and setting it back to ask first takes that back", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("ask");
    await s.authorization.authorize(intent({ toolCallId: "call:first", ownerChoice }));
    const [first] = await s.approvals();
    if (!first) throw new Error("approval expected");
    expect(await s.allowances.activeForAbility(s.ability)).toBeNull();
    await s.respond(first, "approved");
    await s.allowances.set({ approvalRequestId: first.id, allowFor: "always", days: null });
    expect(await s.allowances.activeForAbility(s.ability)).toEqual({ until: null });
    expect(
      await s.allowances.activeForAbility({ ...s.ability, action: "calendar.event.update" }),
    ).toBeNull();
    const elsewhere = { type: "calendar", ref: "calendar:work" } as const;
    expect(
      await s.authorization.authorize(
        intent({ toolCallId: "call:second", ownerChoice, target: elsewhere }),
      ),
    ).toMatchObject({ decision: "allow" });
    await s.allowances.withdrawForAbility(s.ability);
    expect(await s.allowances.activeForAbility(s.ability)).toBeNull();
    expect(await s.allowances.list()).toEqual([]);
    expect(
      await s.authorization.authorize(intent({ toolCallId: "call:third", ownerChoice })),
    ).toMatchObject({ decision: "approval" });
  } finally {
    await s.close();
  }
});

it("[ADR 0370] a few days on a card counts for the ability until it ends", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("ask");
    await s.authorization.authorize(intent({ toolCallId: "call:days", ownerChoice }));
    const [asked] = await s.approvals();
    if (!asked) throw new Error("approval expected");
    await s.respond(asked, "approved");
    await s.allowances.set({ approvalRequestId: asked.id, allowFor: "days", days: 3 });
    const threeDays = 3 * 86_400_000;
    expect(await s.allowances.activeForAbility(s.ability)).toEqual({
      until: new Date(Date.parse(T1) + threeDays).toISOString(),
    });
    s.advance(threeDays);
    expect(await s.allowances.activeForAbility(s.ability)).toBeNull();
  } finally {
    await s.close();
  }
});

it("[ADR 0370] a yes to deleting something can never be made to last", async () => {
  const s = await setup();
  try {
    await s.authorization.authorize(
      intent({ toolCallId: "call:delete-once", actionKind: "DELETE" }),
    );
    const [asked] = await s.approvals();
    if (!asked) throw new Error("approval expected");
    await s.respond(asked, "approved");
    for (const allowFor of ["always", "this_task"] as const)
      await expect(
        s.allowances.set({ approvalRequestId: asked.id, allowFor, days: null }),
      ).rejects.toThrow("ALLOWANCE_ACTION_ASKS_EVERY_TIME");
  } finally {
    await s.close();
  }
});

const phoneApp = (toolCallId: string, app: string, overrides: Partial<DeviceActionIntent> = {}) =>
  intent({
    toolCallId,
    actionId: `action:${toolCallId}`,
    action: "phone_apps.look_up",
    arguments: { app, goal: "哪个 App 最占地方", minutes: 2 },
    actionKind: "READ",
    risk: "LOW",
    target: null,
    firstUse: {
      type: "phone-app",
      ref: app,
      name: app,
      minutes: 2,
      permission: { "zh-CN": `用你的手机操作“${app}”，只看只查` },
    },
    ...overrides,
  });

it("[ADR-0432] asks before the first use of each phone app, with the three answers on the card", async () => {
  const s = await setup();
  try {
    expect(await s.authorization.authorize(phoneApp("call:app-1", "设置"))).toMatchObject({
      decision: "approval",
    });
    const [pending] = await s.approvals();
    expect(pending?.display).toMatchObject({
      displayTitle: "用你的手机操作“设置”，只看只查",
      bodyPreview: "这个只能在你手机的 App 里看。我来点，约 2 分钟，这期间手机先别用。",
      card: { confirm: "只这一次", always: "以后都行", decline: "不用" },
    });
    if (!pending) throw new Error("approval expected");
    await s.respond(pending, "approved");
    expect(await s.authorization.resolve?.(pending.id)).toMatchObject({ decision: "allow" });
    expect(await s.authorization.authorize(phoneApp("call:app-2", "设置"))).toMatchObject({
      decision: "approval",
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0432] remembers “以后都行” for that app only, also after outside content was read, and never for a run nobody asked for", async () => {
  const s = await setup();
  try {
    await s.externalContent.mark(RUN_ID, "web_search");
    await s.authorization.authorize(phoneApp("call:app-1", "设置"));
    const [pending] = await s.approvals();
    if (!pending) throw new Error("approval expected");
    await s.respond(pending, "approved");
    await s.allowances.set({ approvalRequestId: pending.id, allowFor: "always", days: null });
    expect((await s.allowances.list()).map(({ title }) => title)).toEqual([
      "用你的手机操作“设置”，只看只查",
    ]);
    expect(await s.authorization.authorize(phoneApp("call:app-2", "设置"))).toMatchObject({
      decision: "allow",
    });
    expect(await s.authorization.authorize(phoneApp("call:app-3", "地图"))).toMatchObject({
      decision: "approval",
    });
    s.startedByOutsideEvent();
    expect(await s.authorization.authorize(phoneApp("call:app-4", "设置"))).toMatchObject({
      decision: "approval",
    });
  } finally {
    await s.close();
  }
});

it("[ADR-0432] asks when the ability is set to ask first", async () => {
  const s = await setup();
  try {
    s.addDevice();
    const ownerChoice = await s.choose("ask", "phone_apps.look_up");
    expect(
      await s.authorization.authorize(phoneApp("call:app-1", "设置", { ownerChoice })),
    ).toMatchObject({ decision: "approval" });
  } finally {
    await s.close();
  }
});
