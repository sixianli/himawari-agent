import type {
  ApprovalDisplayInput,
  GovernedActionIntent,
  HostDirectoryGrant,
  PermissionDecision,
  RuntimeRequest,
  RuntimeToolInvocation,
  WebProviderId,
} from "@himawari-agent/application";
import { APPROVAL_WAIT_DEFAULT_MS } from "@himawari-agent/application";
import type { ExternalRedactionOptions } from "@himawari-agent/sensitive-capture";
import type { ApprovalDisplayBuilder } from "./production-approval-display.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionFileChanges } from "./production-file-changes.js";
import type { ProductionHostWeb } from "./production-host-web.js";
import type { ProductionPictures } from "./production-pictures.js";
import type { WebToolMemory } from "./web-tool-memory.js";

export interface FileReadBinding {
  readonly revision: number;
  readonly hostId: string;
  readonly grant: HostDirectoryGrant;
  readonly capabilityRef: string;
  readonly capabilityVersion: string;
  readonly maximumBytes: number;
  readonly threadId: string;
  readonly modelRef: string;
  readonly modelIdentity: string;
  readonly providers?: readonly WebProviderId[];
  readonly providerSecrets?: readonly WebProviderSecretBinding[];
}

export interface WebProviderSecretBinding {
  readonly provider: WebProviderId;
  readonly secretRef: string;
  readonly secretVersion: string;
  readonly purpose: string;
}

export type CodingBinding =
  | FileReadBinding
  | (Omit<FileReadBinding, "grant"> & { readonly grant: null });
export interface ProductionFileReadServices {
  binding(call: RuntimeToolInvocation): Promise<CodingBinding | undefined>;
  directoryGrant(
    granted: Pick<HostDirectoryGrant, "id" | "hostId">,
  ): Promise<{ readonly revision: number; readonly grant: HostDirectoryGrant } | undefined>;
  authorize(
    intent: GovernedActionIntent,
    signal?: AbortSignal,
    display?: () => Promise<ApprovalDisplayInput>,
    tellFirst?: () => boolean,
  ): Promise<PermissionDecision>;
  commitDispatch(permission: PermissionDecision, dispatchRef: string): Promise<void>;
  readonly approvalDisplay?: ApprovalDisplayBuilder;
  readonly approvalWaitMs?: number;
  readonly computer?: ProductionComputerTools;
  readonly fileChanges?: ProductionFileChanges;
  readonly hostWeb?: ProductionHostWeb;
  readonly webMemory?: WebToolMemory;
  readonly pictures?: () => ProductionPictures | undefined;
  keptFile?(nameEnds: string): Promise<string | null>;
  externalTag?(): Promise<ExternalRedactionOptions["tag"]>;
}

export type WorkflowAuthority = {
  readonly deploymentId: string;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
};
export interface FileReadExecutionContext {
  readonly signal?: AbortSignal;
  readonly tellFirst?: () => boolean;
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly now: () => string;
  readonly authorityFence: () => number;
  canResumeAuthority?(previous: WorkflowAuthority): Promise<boolean>;
  movedToBackground?(): boolean;
  answerNow?(): boolean;
  assertActive(): Promise<void>;
  assertAuthority?(): Promise<void>;
  load(key: string): Promise<unknown | undefined>;
  save(key: string, value: unknown): Promise<{ readonly ref: string; readonly value: unknown }>;
  saveCopy?(key: string, bytes: Uint8Array, contentType: string): Promise<{ readonly ref: string }>;
}

export function approvalCardExpiry(
  services: Pick<ProductionFileReadServices, "approvalWaitMs">,
  requestedAt: string,
  grantExpiresAt: string | undefined,
): string {
  return new Date(
    Math.min(
      Date.parse(requestedAt) + (services.approvalWaitMs ?? APPROVAL_WAIT_DEFAULT_MS),
      grantExpiresAt === undefined ? Infinity : Date.parse(grantExpiresAt),
    ),
  ).toISOString();
}

export function executionBound(cardExpiresAt: string, call: RuntimeToolInvocation): string {
  return call.executionDeadlineAt !== undefined &&
    Date.parse(call.executionDeadlineAt) < Date.parse(cardExpiresAt)
    ? call.executionDeadlineAt
    : cardExpiresAt;
}
