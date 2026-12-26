import { rm } from "node:fs/promises";
import path from "node:path";
import {
  ApprovalService,
  type GovernedActionIntent,
  type GovernedApprovalRequest,
  GrantService,
  type HostDirectoryGrant,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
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
const FILE = "/work/uploads/t/12 月工资单.pdf";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

function computerWith(state: LockedFileState) {
  const seen: string[] = [];
  const computer: Pick<ProductionComputerTools, "lockedFiles" | "placeFile"> = {
    lockedFiles: {
      inspect: async ({ path: asked }) => {
        seen.push(asked);
        return state;
      },
      unlock: async ({ path: asked, password }, use) => {
        seen.push(asked);
        if (password !== RIGHT) return { state: "wrong_password" };
        const source = (async function* () {
          yield new TextEncoder().encode("net pay 412300");
        })();
        return {
          state: "opened",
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
  return { computer, seen };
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
  const { computer, seen } = computerWith(state);
  const events: Parameters<ProductionInbox["submit"]>[0][] = [];
  const asks = new ProductionPasswordAsks({
    ownerId: OWNER_ID,
    store: repository.authorizationStore(),
    computer,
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
      installedCapabilities: { inspect: async () => undefined },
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
      capabilityHandleRef: null,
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
  return { asks, offered, approvals, use, answered, events, seen };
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
