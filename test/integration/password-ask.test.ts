import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type HostDirectoryGrant,
  type RuntimeToolInvocation,
  VaultService,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { NodeVaultCrypto } from "@himawari-agent/platform-node";
import { type VaultPhoneItemSpec, VaultTestPhone } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import type { ProductionComputerTools } from "../../apps/agent-service/src/production-computer-tools.js";
import type { ProductionInbox } from "../../apps/agent-service/src/production-inbox.js";
import type { LockedFileState } from "../../apps/agent-service/src/production-locked-files.js";
import {
  PASSWORD_ASK_CAPABILITY_REF,
  ProductionPasswordAsks,
} from "../../apps/agent-service/src/production-password-asks.js";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.js";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.js";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const THREAD_ID = "thread-capability-invocation";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const RIGHT = "Sunny-Test-0401";
const CLOUDY = "Cloudy-Test-0401";
const RAINY = "Rainy-Test-0401";
const BANK = "Bank-Test-0401";
const FILE = "/work/uploads/t/12 月工资单.pdf";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function computerWith(state: LockedFileState) {
  const seen: string[] = [];
  const tried: (readonly string[])[] = [];
  const computer: Pick<ProductionComputerTools, "lockedFiles" | "placeFile"> = {
    lockedFiles: {
      inspect: async ({ path: asked }) => {
        seen.push(asked);
        return state;
      },
      unlock: async ({ path: asked, passwords }, use) => {
        seen.push(asked);
        tried.push(passwords);
        const used = passwords.indexOf(RIGHT);
        if (used < 0) return { state: "wrong_password" };
        const source = (async function* () {
          yield new TextEncoder().encode("net pay 412300");
        })();
        return {
          state: "opened",
          used,
          value: await use({ name: "12 月工资单.pdf", bytes: 14, source }),
        };
      },
    },
    placeFile: async ({ directory, name }) => ({
      path: `${directory}/${name.replace(".pdf", " (2).pdf")}`,
      textPath: `${directory}/${name.replace(".pdf", " (2).pdf.txt")}`,
      kind: "pdf",
      encoding: null,
    }),
  };
  return { computer, seen, tried };
}

async function setup(state: LockedFileState = "locked") {
  const resource = await openRepository();
  const { repository, stateRoot } = resource;
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database
    .prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, ?, 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
    )
    .run(OWNER_ID, AGENT_ID, THREAD_ID, T1, RUN_ID);
  database.close();
  let now = T1;
  const clock = { now: () => now };
  let sequence = 0;
  const ids = { next: (prefix: string) => `${prefix}:password:${++sequence}` };
  closers.push(async () => {
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  });
  const { computer, seen, tried } = computerWith(state);
  const pushed: string[] = [];
  const vault = new VaultService({
    store: repository.vault(),
    crypto: new NodeVaultCrypto(),
    notifier: {
      approvalNeeded: async ({ requestId }) => {
        pushed.push(requestId);
      },
    },
    now: () => new Date(Date.parse(now)),
  });
  const phone = new VaultTestPhone();
  const keep = async (spec: Partial<VaultPhoneItemSpec> & Pick<VaultPhoneItemSpec, "values">) => {
    const { id, change } = phone.add({ name: "存过的.pdf", kind: "file", origins: [], ...spec });
    await vault.applyDeviceChange(scope, change);
    now = new Date(Date.parse(now) + 1_000).toISOString();
    return id;
  };
  const faceId = async (requestId: string) => {
    const request = (await vault.snapshot(scope)).pending.find(({ id }) => id === requestId);
    if (!request) throw new Error("NO_REQUEST");
    await vault.approve(
      scope,
      { deviceId: "device-1", confirmed: true },
      await phone.approval({ request, deviceId: "device-1" }),
    );
    return request;
  };
  const events: Parameters<ProductionInbox["submit"]>[0][] = [];
  const asks = new ProductionPasswordAsks({
    ownerId: OWNER_ID,
    store: repository.authorizationStore(),
    computer,
    vault: { scope, service: vault },
    grant: async () => ({ displayPath: "/work" }) as HostDirectoryGrant,
    locale: async () => "zh-CN",
    now: () => Date.parse(now),
  });
  asks.attach(
    {
      submit: async (event) => {
        events.push(event);
        return { accepted: true } as Awaited<ReturnType<ProductionInbox["submit"]>>;
      },
    },
    { mainThread: { read: async () => THREAD_ID }, openSubthread: async () => false },
  );
  const registry = productionToolActionRegistry();
  const store = repository.authorizationStore();
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  const authority = () => SERVICE_AUTHORITY.lease;
  const externalContent = new ContextExternalContent({
    configuration: scope,
    state: repository,
    source,
    authority,
    clock,
  });
  const ledger = repository.actionLedger();
  const tools = new ProductionRuntimeTools({
    ...runtimeToolFixture().options,
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    assertRunActive: async () => undefined,
    passwordAsks: asks,
    ownerScope: new OwnerScopeAuthorization({
      externalContent,
      configuration: scope,
      store,
      audit: repository.auditLedger(),
      state: repository,
      authority,
      source,
      registry,
      ledger,
      clock,
      ids,
      intentLifetimeMs: 600_000,
    }),
    ledger,
    externalContent,
    toolActions: registry,
    clock,
  });
  const offered = await tools.listAuthorized(RUN_ID);
  const call = (
    toolCallId: string,
    capabilityRef: string,
    args: RuntimeToolInvocation["arguments"],
  ) =>
    ({
      runId: RUN_ID,
      toolCallId,
      capabilityRef,
      arguments: args,
      dataClassification: "private",
      executionDeadlineAt: new Date(Date.parse(T1) + 600_000).toISOString(),
      context: {
        threadId: THREAD_ID,
        modelRef: "model:test",
        executionLease: {
          deploymentId: SERVICE_AUTHORITY.product.deploymentId,
          authorityEpoch: SERVICE_AUTHORITY.product.authorityEpoch,
          fencingToken: SERVICE_AUTHORITY.product.fencingToken,
        },
        continuationRef: null,
      } as never,
    }) satisfies RuntimeToolInvocation;
  const approvals = async () =>
    (await store.listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  const answer = async (yes: boolean) => {
    const pending = (await approvals()).find(({ status }) => status === "pending");
    if (!pending) throw new Error("NO_CARD");
    const intent = pending.intentSnapshot as GovernedActionIntent;
    await new ApprovalService({ store, clock }).respond({
      approvalRequestId: pending.id,
      expectedRevision: pending.revision,
      semanticSnapshotHash: pending.semanticSnapshotHash,
      response: yes
        ? {
            decision: "approved",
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
        : { decision: "denied" },
    });
    now = new Date(Date.parse(now) + 1_000).toISOString();
  };
  const use = (id: string, args: RuntimeToolInvocation["arguments"]) =>
    tools.execute(call(id, PASSWORD_ASK_CAPABILITY_REF, args));
  const answered = async (yes: boolean) => {
    const card = (await approvals()).find(({ status }) => status === "pending");
    await answer(yes);
    const settled = await store.getApproval(card?.id ?? "");
    if (!settled) throw new Error("NO_CARD");
    expect(await asks.answered(settled)).toBe(true);
  };
  return {
    asks,
    offered,
    approvals,
    use,
    answered,
    events,
    seen,
    tried,
    vault,
    keep,
    faceId,
    pushed,
  };
}

describe("[ADR-0409] asking the owner for a password on a card", () => {
  it("opens the one file only with the right password, and tells the model where it is", async () => {
    const { asks, offered, approvals, use, answered, events, seen } = await setup();
    expect(offered.map(({ name }) => name)).toContain("password_ask");
    const left = await use("ask", { for: "file", path: FILE, why: "看看多在哪一项" });
    expect(left.outcome, JSON.stringify(left)).toBe("succeeded");
    expect(left.modelContent).toContain("输入卡已经留在对话里");
    const [card] = await approvals();
    if (!card) throw new Error("NO_CARD");
    expect(card.display).toMatchObject({
      displayTitle: "“12 月工资单.pdf”要密码才能打开",
      bodyPreview: "看看多在哪一项",
      passwordAsk: { use: "file", name: "12 月工资单.pdf", path: "uploads/t/12 月工资单.pdf" },
      card: { confirm: "输入密码", decline: "先不给" },
    });
    expect(await asks.open(card.id, "Rainy-Test-0401")).toBe("wrong_password");
    expect(await asks.open(card.id, RIGHT)).toBe("opened");
    await answered(true);
    expect(events).toHaveLength(1);
    expect(events[0]?.summary).toContain("/work/uploads/t/12 月工资单 (2).pdf.txt");
    expect(new Set(seen)).toEqual(new Set(["uploads/t/12 月工资单.pdf"]));
    expect(await asks.open(card.id, RIGHT)).toBe("gone");
    const kept = JSON.stringify([left, await approvals(), events]);
    expect(kept).not.toContain(RIGHT);
    expect(kept).not.toContain("Rainy-Test-0401");
  });

  const waitingCard = async (context: Awaited<ReturnType<typeof setup>>) => {
    await context.use("ask", { for: "file", path: FILE });
    const [card] = await context.approvals();
    if (!card) throw new Error("NO_CARD");
    return card.id;
  };

  it("opens the next file with a saved password after one Face ID, and notes which one fit", async () => {
    const context = await setup();
    const { asks, keep, faceId, vault, tried, events, answered } = context;
    await keep({ values: { password: CLOUDY } });
    const fits = await keep({ values: { password: RIGHT } });
    await keep({ values: { password: RAINY } });
    await keep({
      kind: "login",
      origins: ["https://bank.example.com"],
      values: { password: BANK },
    });
    const card = await waitingCard(context);
    const asked = await asks.askSaved(card);
    if (!asked) throw new Error("NOT_ASKED");
    expect(tried).toEqual([]);
    const request = await faceId(asked.requestId);
    expect(request.origin).toBe(`himawari-file:${card}`);
    expect(await asks.openSaved(card, asked.requestId)).toBe("opened");
    expect(tried).toEqual([[RAINY, RIGHT, CLOUDY]]);
    expect(context.pushed).toEqual([]);
    const outcomes = (await vault.usage(scope, null)).filter(({ outcome }) => outcome === "filled");
    expect(outcomes.map(({ itemId }) => itemId)).toEqual([fits]);
    await answered(true);
    expect(events[0]?.summary).toContain("/work/uploads/t/12 月工资单 (2).pdf");
    expect(
      JSON.stringify([events, await context.approvals(), await vault.snapshot(scope)]),
    ).not.toContain(RIGHT);
  });

  it("says none of the saved ones fit, and still takes a typed one", async () => {
    const context = await setup();
    const { asks, keep, faceId } = context;
    await keep({ values: { password: RAINY } });
    const card = await waitingCard(context);
    const asked = await asks.askSaved(card);
    await faceId(asked?.requestId ?? "");
    expect(await asks.openSaved(card, asked?.requestId ?? "")).toBe("wrong_password");
    expect(await asks.open(card, RIGHT)).toBe("opened");
  });

  it("touches no file without Face ID, for another card, or with nothing saved", async () => {
    const context = await setup();
    const { asks, keep, vault, tried } = context;
    const card = await waitingCard(context);
    expect(await asks.askSaved(card)).toBeNull();
    await keep({ values: { password: RIGHT } });
    expect(await asks.askSaved("approval:not-there")).toBeNull();
    const asked = await asks.askSaved(card);
    const requestId = asked?.requestId ?? "";
    expect(await asks.openSaved("approval:not-there", requestId)).toBe("gone");
    expect(await asks.openSaved(card, "vr_another")).toBe("gone");
    const nonce = (await vault.snapshot(scope)).pending[0]?.nonce;
    await vault.deny(scope, { requestId, nonce });
    expect(await asks.openSaved(card, requestId)).toBe("failed");
    expect(tried).toEqual([]);
  });

  it("says it was not opened when the card is approved without a password, and leaves it when declined", async () => {
    const first = await setup();
    await first.use("ask", { for: "file", path: FILE });
    await first.answered(true);
    expect(first.events[0]?.summary).toContain("没有打开");
    const second = await setup();
    await second.use("ask", { for: "file", path: FILE });
    await second.answered(false);
    expect(second.events[0]?.summary).toContain("先不给");
  });

  it("asks for a website by its address, never by the model's words, and refuses anything else", async () => {
    const { asks, approvals, use, answered, events } = await setup();
    await use("save", { for: "vault", site: "https://www.sakura-pay.example/login?next=1" });
    const [card] = await approvals();
    expect(card?.display).toMatchObject({
      displayTitle: "把 sakura-pay.example 的密码存进保险箱",
      bodyPreview: "不用打在聊天里。",
      passwordAsk: { use: "vault", site: "sakura-pay.example" },
    });
    expect(await asks.open(card?.id ?? "", RIGHT)).toBe("gone");
    await answered(true);
    expect(events[0]?.summary).toContain("存进了保险箱");
    for (const [id, args] of [
      ["bad-1", { for: "vault", site: "我的银行" }],
      ["bad-2", { for: "vault" }],
      ["bad-3", { for: "file" }],
    ] as const)
      expect(await use(id, args)).toMatchObject({ errorCode: "PASSWORD_ASK_INPUT_INVALID" });
    expect(await approvals()).toHaveLength(1);
  });

  it.each(["open", "missing", "unsupported", "failed"] as const)(
    "leaves no card for a file that is %s",
    async (state) => {
      const { approvals, use } = await setup(state);
      const result = await use("ask", { for: "file", path: FILE });
      expect(result.modelContent).toContain("没有出卡");
      expect(await approvals()).toHaveLength(0);
    },
  );
});
