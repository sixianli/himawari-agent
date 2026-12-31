import type { AgentId, MemoryId, OwnerId } from "@himawari-agent/domain";

export interface MemoryReminderSchedule {
  readonly dueAt: string;
  readonly remindAt: string;
  readonly repeat: "none" | "yearly";
  readonly floating: boolean;
  readonly timeZone: string | null;
}

export const MEMORY_REMINDER_TITLE_LIMIT = 20;

export type MemoryReminderCreator = "owner" | "self";

export interface MemoryReminder extends MemoryReminderSchedule {
  readonly id: string;
  readonly title: string | null;
  readonly createdBy: MemoryReminderCreator;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly memoryId: MemoryId;
  readonly status: "scheduled" | "dismissed" | "cancelled";
  readonly dismissedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemoryReminderStorePort {
  schedule(reminder: MemoryReminder): Promise<void>;
  listDue(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly now: string;
    readonly limit: number;
  }): Promise<readonly MemoryReminder[]>;
  countDue(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly now: string;
  }): Promise<number>;
  listUpcoming(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly from: string;
    readonly to: string;
    readonly limit: number;
    readonly remindAfter?: string;
  }): Promise<readonly MemoryReminder[]>;
  listCancelled(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly limit: number;
  }): Promise<readonly MemoryReminder[]>;
  listFloating(input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
  }): Promise<readonly MemoryReminder[]>;
  moveFloating(input: {
    readonly id: string;
    readonly expectedUpdatedAt: string;
    readonly dueAt: string;
    readonly remindAt: string;
    readonly timeZone: string;
    readonly updatedAt: string;
  }): Promise<boolean>;
  read(id: string): Promise<MemoryReminder | undefined>;
  update(input: {
    readonly id: string;
    readonly expectedUpdatedAt: string;
    readonly status: MemoryReminder["status"];
    readonly dueAt: string;
    readonly remindAt: string;
    readonly dismissedAt: string | null;
    readonly updatedAt: string;
  }): Promise<boolean>;
}
