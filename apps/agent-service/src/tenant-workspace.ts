import type {
  AuthorityFence,
  AutomaticActionReviewPort,
  ClockPort,
  IdGeneratorPort,
  ProductAuthorityFence,
  ProductConfiguration,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type MacOsKeychainProviderSecretSource,
  type MacOsKeychainSecretSource,
  type SystemdCredentialSecretSource,
  type SystemdProviderSecretSource,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { createComputerCommands } from "./computer-commands.js";
import type { ProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import { createConfiguredComputerTools } from "./production-computer-tools.js";
import { createProductionFileReadServices } from "./production-file-read-services.js";
import { createConfiguredHostWeb } from "./production-host-web.js";
import { createProductionModelEgress } from "./production-model-egress.js";
import { writeStartupStep } from "./state-root-takeover.js";
import type { TenantParts } from "./tenant-runtime-parts.js";
import {
  OFFLINE_CODING_NETWORK,
  WorkspaceAutoAuthorization,
} from "./workspace-auto-authorization.js";

export interface WorkspaceNeeds {
  readonly authorityLifecycle: ProductionAuthorityLifecycle;
  readonly authority: ProductAuthorityFence;
  readonly authorityLease: AuthorityFence;
  readonly configuration: ProductConfiguration;
  readonly repository: SqliteProductStateRepository;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly output: NodeJS.WritableStream;
  readonly sources:
    | Readonly<{ provider: MacOsKeychainProviderSecretSource; keys: MacOsKeychainSecretSource }>
    | Readonly<{ provider: SystemdProviderSecretSource; keys: SystemdCredentialSecretSource }>;
  readonly errorOutput: NodeJS.WritableStream;
  readonly parts: TenantParts;
  readonly automaticReview: AutomaticActionReviewPort | undefined;
}

export async function startWorkspace({
  authorityLifecycle,
  authority,
  authorityLease,
  configuration,
  repository,
  clock,
  ids,
  output,
  sources,
  errorOutput,
  parts,
  automaticReview,
}: WorkspaceNeeds) {
  const invocationAuthority = () =>
    Object.freeze({
      product: authorityLifecycle.authorityFence() ?? authority,
      lease: authorityLifecycle.authorityLease() ?? authorityLease,
    });
  const workspaceNetwork = configuration.runPolicy?.coding ? OFFLINE_CODING_NETWORK : undefined;
  const workspaceAuto =
    workspaceNetwork && configuration.runPolicy?.coding
      ? new WorkspaceAutoAuthorization({
          configuration,
          repository,
          clock,
          ids,
          network: workspaceNetwork,
        })
      : undefined;
  if (workspaceAuto) await workspaceAuto.sync(invocationAuthority().lease);
  const trialDrafts =
    workspaceNetwork && configuration.runPolicy?.coding
      ? new WorkspaceAutoAuthorization({
          configuration,
          repository,
          clock,
          ids,
          network: workspaceNetwork,
          use: "trial_draft",
        })
      : undefined;
  if (trialDrafts) await trialDrafts.sync(invocationAuthority().lease);
  writeStartupStep(output, "workspace-synced");
  const hostWeb = createConfiguredHostWeb({
    runPolicy: configuration.runPolicy,
    secrets: sources.provider,
    onReadFailed: (failure) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...failure }),
  });
  const computer = createConfiguredComputerTools(configuration, {
    draftOf: async (runId) => (await parts.trials?.of(runId))?.draft ?? runId,
  });
  const readCommands = computer?.commands;
  const computerCommands = readCommands
    ? createComputerCommands({
        read: (candidates, deadlineAt) =>
          readCommands({ ownerId: configuration.ownerId, candidates, deadlineAt }),
        onFailed: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "computer.commands_unreadable",
            code: stableErrorCode(error),
          }),
      })
    : undefined;
  let externalEgress: ReturnType<typeof createProductionModelEgress> | undefined;
  const fileReadServices = createProductionFileReadServices({
    configuration,
    pictures: () => parts.pictures,
    fileChangeAsker: () => parts.fileChangeAsker,
    fileChangeNotes: () => parts.fileChangeNotes,
    threadTitle: async (threadId) =>
      parts.approvalThreadTitle ? parts.approvalThreadTitle(threadId) : null,
    repository,
    authority: invocationAuthority,
    clock,
    ids,
    ...(hostWeb ? { hostWeb } : {}),
    ...(computer ? { computer } : {}),
    externalTag: async () => {
      externalEgress ??= createProductionModelEgress(configuration, sources);
      try {
        return await externalEgress.externalTag();
      } catch (error) {
        externalEgress = undefined;
        throw error;
      }
    },
    ...(automaticReview ? { automaticReview } : {}),
    ...(workspaceAuto ? { workspaceAuto } : {}),
    ...(trialDrafts ? { trialDrafts } : {}),
    inTrial: async (runId) => (await parts.trials?.of(runId)) !== undefined,
  });
  return {
    computer,
    invocationAuthority,
    computerCommands,
    workspaceNetwork,
    fileReadServices,
    hostWeb,
  };
}
