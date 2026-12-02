import type { AppConnectionScope } from "./app-connections.js";

export interface PendingAuthorizationRecord {
  readonly state: string;
  readonly kind: string;
  readonly payloadRef: string;
  readonly expiresAt: string;
}

export interface PendingAuthorizationStorePort {
  save(
    input: AppConnectionScope & {
      readonly state: string;
      readonly kind: string;
      readonly payloadRef: string;
      readonly expiresAt: string;
    },
  ): Promise<readonly string[]>;
  list(
    input: AppConnectionScope & { readonly kind: string },
  ): Promise<readonly PendingAuthorizationRecord[]>;
  remove(input: AppConnectionScope & { readonly state: string }): Promise<readonly string[]>;
  removeExpired(input: AppConnectionScope & { readonly now: string }): Promise<readonly string[]>;
}
