import type { DeviceId, OwnerId } from "@himawari-agent/domain";
import type { GatewayAuthenticationContext } from "./gateway.js";

export type RecentAuthenticationEvidenceSource = "device_confirmation_key";

export interface RecentAuthenticationEvidence {
  readonly source: RecentAuthenticationEvidenceSource;
  readonly externalSubjectRef: string;
  readonly ownerId: OwnerId;
  readonly deviceId: DeviceId;
  readonly authenticationRef: string;
  readonly authenticatedAt: string;
  readonly expiresAt: string;
}

export interface RecentAuthenticationPolicy {
  readonly maximumAgeMilliseconds: number;
  readonly clockSkewMilliseconds: number;
}

export interface RecentAuthenticationGuardPort {
  assertRecentAuthentication(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly expectedAuthenticationRef: string | null;
  }): Promise<RecentAuthenticationEvidence>;
}
