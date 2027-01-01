import { rm } from "node:fs/promises";
import path from "node:path";
import type {
  ApprovalAnswerGoesTo,
  ApprovalRequest,
  GovernedApprovalRequest,
} from "@himawari-agent/application";
import { gatewayV2MessageSchema } from "@himawari-agent/gateway-contracts";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.js";
import { createProductionApprovalGateway } from "../../apps/agent-service/src/production-approval-gateway.js";
import { productionFileChangeAsker } from "../../apps/agent-service/src/production-file-change-approvals.js";
import { skillTrialAsker } from "../../apps/agent-service/src/production-skill-trial-reports.js";
import { SKILL_WRITE_CAPABILITY_REF } from "../../apps/agent-service/src/production-skill-writer.js";
import {
  productionToolActionRegistry,
  skillTrialRow,
} from "../../apps/agent-service/src/production-tool-actions.js";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
  T1,
} from "../fixtures/sqlite-capability-invocation-fixture.js";

const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const NEXT_WEEK = new Date(Date.parse(T1) + 7 * 86_400_000).toISOString();
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function phone() {
  const { repository, stateRoot } = await openRepository();
  cleanups.push(async () => {
    await repository.close();
    await rm(stateRoot, { recursive: true, force: true });
  });
  const inProduct = (sql: string) => {
    const handle = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
    try {
      handle.prepare(sql).run(RUN_ID);
    } finally {
      handle.close();
    }
  };
  inProduct(
    "UPDATE triggers SET source_type = 'external_event' WHERE id = (SELECT trigger_id FROM runs WHERE id = ?)",
  );
  const clock = { now: () => T1 };
  const store = repository.authorizationStore();
  const registry = productionToolActionRegistry();
  const authority = () => SERVICE_AUTHORITY.lease;
  const source = repository.runExecutionSource(OWNER_ID, AGENT_ID);
  let sequence = 0;
  const ownerScope = new OwnerScopeAuthorization({
    externalContent: new ContextExternalContent({
      configuration: scope,
      state: repository,
      source,
      authority,
      clock,
    }),
    allowances: new OwnerAllowances({
      configuration: scope,
      state: repository,
      store,
      authority,
      clock,
    }),
    configuration: scope,
    store,
    audit: repository.auditLedger(),
    state: repository,
    authority,
    source,
    registry,
    ledger: repository.actionLedger(),
    clock,
    ids: { next: (prefix: string) => `${prefix}:outlive:${++sequence}` },
    intentLifetimeMs: 600_000,
  });
  const told: ApprovalRequest[] = [];
  const gateway = createProductionApprovalGateway({
    configuration: scope,
    repository,
    authority: () => SERVICE_AUTHORITY.product,
    executionAuthority: authority,
    clock,
    access: { authorize: async () => ({ allowed: true, reasonCode: "TEST_OWNER" }) },
    recentAuthentication: {
      assertRecentAuthentication: async () => {
        throw new Error("unused");
      },
    },
    onApprovalResolved: async (approval) => {
      told.push(approval);
    },
  });
  const onlyCard = async () => {
    const cards = (await store.listApprovals(OWNER_ID, AGENT_ID, {
      status: "pending",
    })) as readonly GovernedApprovalRequest[];
    expect(cards).toHaveLength(1);
    return cards[0] as GovernedApprovalRequest;
  };
  const endTurn = () => inProduct("UPDATE runs SET status = 'completed' WHERE id = ?");
  const agree = (card: GovernedApprovalRequest) =>
    gateway.request(
      {
        ownerId: OWNER_ID,
        subjectId: OWNER_ID,
        deviceId: "device-phone" as never,
        authenticatedAt: T1,
        authenticationRef: "session-phone",
      },
      gatewayV2MessageSchema.parse({
        schemaVersion: "gateway.v2",
        kind: "command",
        type: "approval.respond",
        messageId: `message-${card.id}`,
        correlationId: `correlation-${card.id}`,
        causationId: null,
        dataClassification: "private",
        risk: "high",
        authorizationRef: "authorization-outlive",
        authority: SERVICE_AUTHORITY.product,
        actor: { actorType: "owner", actorId: OWNER_ID },
        scope,
        idempotencyKey: `key-${card.id}`,
        payload: {
          approvalRequestId: card.id,
          expectedRevision: card.revision,
          decision: "approved",
          semanticSnapshotHash: card.semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: null,
        },
      }) as never,
    );
  const askInTurn = async (answerGoesTo: ApprovalAnswerGoesTo) => {
    const row = registry.forCapability(SKILL_WRITE_CAPABILITY_REF);
    if (!row) throw new Error("row expected");
    await ownerScope.authorize(
      {
        runId: RUN_ID,
        toolCallId: "call-ask",
        capabilityRef: SKILL_WRITE_CAPABILITY_REF,
        arguments: { action: "propose", name: "report", title: "报销表" },
        dataClassification: "private",
        executionDeadlineAt: NEXT_WEEK,
      },
      skillTrialRow(row),
      async (_key: string, value: unknown) => value,
      undefined,
      { step: "ask", ask: { until: NEXT_WEEK, answerGoesTo } },
    );
  };
  const cards = {
    "a held file change": () =>
      productionFileChangeAsker({ ownerScope, registry }).ask({
        runId: RUN_ID,
        toolCallId: "call-file",
        step: "file:1",
        askUntil: NEXT_WEEK,
        dataClassification: "private",
        card: {
          kind: "modified",
          items: [{ path: "game.html", recoverable: false, outsideRun: true }],
        },
      }),
    "a skill nobody could check": () =>
      skillTrialAsker({ ownerScope, registry, clock, askForDays: 7 })({
        trial: {
          id: "trial-1",
          runId: RUN_ID,
          toolCallId: "call-skill",
          name: "report",
          digest: "digest-1",
        },
        title: "报销表",
        files: [
          { path: "SKILL.md", bytes: new TextEncoder().encode("---\nname: report\n---\n做报销表") },
        ],
      } as never),
  };
  return { store, told, onlyCard, endTurn, agree, askInTurn, cards };
}

describe("[I-261231-i3lo] a card stays answerable for as long as somebody waits for its answer", () => {
  it.each(["a held file change", "a skill nobody could check"] as const)(
    "takes the owner's yes to %s after the turn that asked is over",
    async (kind) => {
      const s = await phone();
      await s.cards[kind]();
      const card = await s.onlyCard();
      s.endTurn();
      await s.agree(card);
      expect(await s.store.getApproval(card.id)).toMatchObject({ status: "approved" });
      expect(s.told.map(({ id, status }) => [id, status])).toEqual([[card.id, "approved"]]);
    },
  );

  it("REVERSE: a yes that only the ended turn could have used changes nothing, says so and clears the card", async () => {
    const s = await phone();
    await s.askInTurn("run");
    const card = await s.onlyCard();
    s.endTurn();
    await expect(s.agree(card)).rejects.toMatchObject({
      code: "PORT_CONFLICT",
      details: { reasonCode: "APPROVAL_RUN_OVER" },
    });
    expect(await s.store.getApproval(card.id)).toMatchObject({ status: "expired", grantId: null });
  });

  it("the same card is answered normally while its turn still waits", async () => {
    const s = await phone();
    await s.askInTurn("run");
    const card = await s.onlyCard();
    await s.agree(card);
    expect(await s.store.getApproval(card.id)).toMatchObject({ status: "approved" });
  });
});
