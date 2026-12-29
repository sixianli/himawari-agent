export interface ChatAppScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export type ChatAppConnectionStatus = "waiting_for_owner" | "connected" | "needs_reconnect";

export interface ChatAppConnectionRecord {
  readonly app: string;
  readonly status: ChatAppConnectionStatus;
  readonly stateRef: string;
  readonly connectedAt: string | null;
  readonly updatedAt: string;
}

export type ChatAppMessageStatus = "waiting" | "admitted" | "withdrawn" | "failed";

export interface ChatAppMessageRecord {
  readonly app: string;
  readonly externalId: string;
  readonly status: ChatAppMessageStatus;
  readonly contentRef: string | null;
  readonly messageId: string | null;
  readonly runId: string | null;
  readonly attempts: number;
  readonly receivedAt: string;
}

export type ChatAppDeliveryKind = "answer" | "still_working" | "needs_approval" | "run_failed";
export type ChatAppDeliveryState = "sending" | "sent" | "failed";

export interface ChatAppDeliveryRecord {
  readonly kind: ChatAppDeliveryKind;
  readonly subject: string;
  readonly state: ChatAppDeliveryState;
  readonly attempts: number;
  readonly reasonCode: string | null;
  readonly updatedAt: string;
}

export interface ChatAppTurnAnswer {
  readonly messageId: string;
  readonly contentRef: string;
}

export interface ChatAppOpenTurn {
  readonly app: string;
  readonly runId: string;
  readonly threadId: string;
  readonly runStatus: string;
  readonly foldedInto: string | null;
  readonly createdAt: string;
  readonly questions: readonly ChatAppMessageRecord[];
  readonly answers: readonly ChatAppTurnAnswer[];
  readonly deliveries: readonly ChatAppDeliveryRecord[];
}

export interface ChatAppMessageCopies {
  readonly contentRef: string;
  readonly promptRefs: readonly string[];
  readonly historyRefs: readonly string[];
}

export interface ChatAppCopyReplacement {
  readonly from: string;
  readonly to: string;
  readonly contentDigest: string;
}

export interface ChatAppStorePort {
  listConnections(input: ChatAppScope): Promise<readonly ChatAppConnectionRecord[]>;
  saveConnection(
    input: ChatAppScope & {
      readonly app: string;
      readonly status: ChatAppConnectionStatus;
      readonly stateRef: string;
      readonly connectedAt: string | null;
      readonly now: string;
    },
  ): Promise<readonly string[]>;
  removeConnection(input: ChatAppScope & { readonly app: string }): Promise<readonly string[]>;
  receive(
    input: ChatAppScope & {
      readonly app: string;
      readonly externalId: string;
      readonly contentRef: string;
      readonly now: string;
    },
  ): Promise<boolean>;
  readMessage(
    input: ChatAppScope & { readonly app: string; readonly externalId: string },
  ): Promise<ChatAppMessageRecord | undefined>;
  listWaiting(
    input: ChatAppScope & { readonly limit: number },
  ): Promise<readonly ChatAppMessageRecord[]>;
  settleMessage(
    input: ChatAppScope & {
      readonly app: string;
      readonly externalId: string;
      readonly status: ChatAppMessageStatus;
      readonly messageId?: string;
      readonly runId?: string;
      readonly attempted?: true;
      readonly now: string;
    },
  ): Promise<void>;
  clearContent(
    input: ChatAppScope & { readonly app: string; readonly externalId: string },
  ): Promise<string | null>;
  listOpenTurns(
    input: ChatAppScope & { readonly limit: number },
  ): Promise<readonly ChatAppOpenTurn[]>;
  recordDelivery(
    input: ChatAppScope & {
      readonly runId: string;
      readonly kind: ChatAppDeliveryKind;
      readonly subject: string;
      readonly state: ChatAppDeliveryState;
      readonly reasonCode: string | null;
      readonly now: string;
    },
  ): Promise<void>;
  closeTurn(input: ChatAppScope & { readonly runId: string; readonly now: string }): Promise<void>;
  copiesOfMessage(
    input: ChatAppScope & { readonly messageId: string },
  ): Promise<ChatAppMessageCopies | null>;
  replaceCopies(
    input: ChatAppScope & {
      readonly messageId: string;
      readonly replacements: readonly ChatAppCopyReplacement[];
      readonly uploadRefs: readonly string[];
    },
  ): Promise<void>;
  appOfRun(input: ChatAppScope & { readonly runId: string }): Promise<string | null>;
  countReceived(
    input: ChatAppScope & { readonly since: string },
  ): Promise<readonly { readonly app: string; readonly messages: number }[]>;
}
