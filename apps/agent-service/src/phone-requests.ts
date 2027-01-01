import { pushTopic } from "./push-topic.js";

export const PHONE_REQUEST_KINDS = [
  "device_action",
  "mcp_grant",
  "vault_approval",
  "vault_code",
] as const;
export type PhoneRequestKind = (typeof PHONE_REQUEST_KINDS)[number];

type WaitingIds = () => Promise<readonly string[]>;

export function phoneRequestNotificationId(kind: PhoneRequestKind, id: string): string {
  return `${kind}-${pushTopic(id)}`;
}

export class PhoneRequests {
  readonly #waiting = new Map<PhoneRequestKind, WaitingIds>();

  watch(kind: PhoneRequestKind, waiting: WaitingIds): void {
    this.#waiting.set(kind, waiting);
  }

  async isWaiting(kind: PhoneRequestKind, id: string): Promise<boolean> {
    const waiting = this.#waiting.get(kind);
    return waiting === undefined || (await waiting()).includes(id);
  }

  async settled(notificationIds: readonly string[]): Promise<readonly string[]> {
    const settled: string[] = [];
    for (const kind of PHONE_REQUEST_KINDS) {
      const asked = notificationIds.filter((id) => id.startsWith(`${kind}-`));
      const waiting = asked.length === 0 ? undefined : this.#waiting.get(kind);
      if (!waiting) continue;
      const open = new Set((await waiting()).map((id) => phoneRequestNotificationId(kind, id)));
      settled.push(...asked.filter((id) => !open.has(id)));
    }
    return settled;
  }
}
