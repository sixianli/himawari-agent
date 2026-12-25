import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ApprovalPurchase,
  type AuthorityFence,
  type ClockPort,
  type IdempotentAgentCommand,
  type JsonObject,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";

export interface PurchaseOrder {
  readonly number: string;
  readonly total: string;
  readonly cancel?: string | undefined;
}

export interface PurchaseRecord {
  readonly state: "pressed" | "paid" | "not_placed";
  readonly purchase: ApprovalPurchase;
  readonly runId: string;
  readonly toolCallId: string;
  readonly step: string;
  readonly pressedAt: string;
  readonly order: PurchaseOrder | null;
}

export interface PurchaseRecords {
  read(site: string): Promise<PurchaseRecord | undefined>;
  press(record: Omit<PurchaseRecord, "state" | "order" | "pressedAt">): Promise<boolean>;
  settle(
    record: PurchaseRecord,
    outcome: { readonly state: "paid" | "not_placed"; readonly order: PurchaseOrder | null },
  ): Promise<void>;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const purchaseKey = (site: string) => `purchase:${site}`;

export function purchaseRecords(options: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly state: Pick<SqliteProductStateRepository, "readScopedState" | "commitStateAndEvents">;
  readonly authority: () => AuthorityFence;
  readonly clock: ClockPort;
}): PurchaseRecords {
  const { configuration, state, authority, clock } = options;
  const { ownerId, agentId } = configuration;
  const stored = (site: string) => state.readScopedState(ownerId, agentId, purchaseKey(site));
  const commit = async (record: PurchaseRecord, expectedRevision: number | null) => {
    const key = purchaseKey(record.purchase.site);
    const value = { ...record } as unknown as JsonObject;
    await state.commitStateAndEvents({
      command: {
        ownerId,
        agentId,
        commandType: `purchase.${record.state}`,
        idempotencyKey:
          `purchase:${digest([key, expectedRevision, value])}` as IdempotentAgentCommand["idempotencyKey"],
        commandFingerprint: digest([expectedRevision, value]),
        authority: authority(),
      },
      state: { key, expectedRevision, value },
      events: [],
      resultRef: key,
      committedAt: clock.now(),
    });
  };
  const recordOf = async (site: string) =>
    (await stored(site))?.value as unknown as PurchaseRecord | undefined;
  return {
    read: recordOf,
    press: async (pressing) => {
      const current = await stored(pressing.purchase.site);
      if (current?.value["state"] === "pressed") return false;
      try {
        await commit(
          { ...pressing, state: "pressed", pressedAt: clock.now(), order: null },
          current?.revision ?? null,
        );
        return true;
      } catch (error) {
        if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.CONFLICT)
          return false;
        throw error;
      }
    },
    settle: async (record, outcome) => {
      const current = await stored(record.purchase.site);
      if (
        current?.value["toolCallId"] !== record.toolCallId ||
        current.value["state"] !== "pressed"
      )
        return;
      await commit({ ...record, ...outcome }, current.revision);
    },
  };
}
