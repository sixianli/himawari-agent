import type { DeviceId, OwnerId } from "@himawari-agent/domain";
import type { GatewayAuthenticationContext } from "./gateway.js";
import type { VerifiedIdentityAssertion } from "./identity.js";

export type RecentAuthenticationEvidenceSource =
  | "cloudflare_access_login_time"
  | "built_in_mfa"
  | "provider_step_up"
  | "device_confirmation_key";

export interface RecentAuthenticationEvidence {
  readonly source: RecentAuthenticationEvidenceSource;
  readonly externalSubjectRef: string;
  readonly ownerId: OwnerId;
  readonly deviceId: DeviceId;
  readonly authenticationRef: string;
  readonly authenticatedAt: string;
  readonly expiresAt: string;
}

export interface RecentAuthenticationProviderResult {
  readonly source: RecentAuthenticationEvidenceSource;
  readonly externalSubjectRef: string;
  readonly authenticatedAt: string;
  readonly expiresAt: string;
}

export interface RecentAuthenticationEvidenceProvider {
  read(input: {
    readonly assertionToken: string;
    readonly assertion: VerifiedIdentityAssertion;
    readonly providerSubject: string;
  }): Promise<RecentAuthenticationProviderResult>;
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
