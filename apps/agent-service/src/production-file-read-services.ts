import {
  ActionPolicyService,
  type AutomaticActionReviewPort,
  CapabilityHandleService,
  type CapabilityInvocationAuthority,
  type CapabilityManifest,
  type ClockPort,
  type HostDirectoryGrant,
  hostDirectoryGrantStateKey,
  type IdGeneratorPort,
  isModelVisible,
  type ProductConfiguration,
  type RunId,
  type RunPolicyConfiguration,
  THREAD_ARTIFACT_LIST_LIMIT,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
  type WebProviderId,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import type { ExternalRedactionOptions } from "@himawari-agent/sensitive-capture";
import { externalEventOrigin } from "./context-external-content.js";
import { createApprovalDisplayBuilder } from "./production-approval-display.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionFileChangeNotes } from "./production-file-change-notes.js";
import { type FileChangeAsker, ProductionFileChanges } from "./production-file-changes.js";
import type {
  ProductionFileReadServices,
  WebProviderSecretBinding,
} from "./production-file-read-workflow.js";
import type { ProductionHostWeb } from "./production-host-web.js";
import { configuredModelDisclosureIdentity } from "./production-model-disclosure.js";
import { configuredRouteCapabilityFacts } from "./production-tool-actions.js";
import { PublicSearchAuthorization } from "./public-search-authorization.js";
import { WebToolMemory } from "./web-tool-memory.js";
import type { WorkspaceAutoAuthorization } from "./workspace-auto-authorization.js";

export async function keptFilePath(
  store: Pick<ThreadArtifactStorePort, "list">,
  scope: ThreadArtifactScope,
  nameEnds: string,
): Promise<string | null> {
  const { items } = await store.list({
    ...scope,
    threadId: null,
    kind: null,
    latestOnly: true,
    search: nameEnds,
    before: null,
    limit: THREAD_ARTIFACT_LIST_LIMIT,
  });
  return (
    items.find(({ path, deletedAt }) => deletedAt === null && path.endsWith(nameEnds))?.path ?? null
  );
}

export function createProductionFileReadServices(options: {
  readonly configuration: ProductConfiguration;
  readonly repository: Pick<
    SqliteProductStateRepository,
    | "readScopedState"
    | "commitStateAndEvents"
    | "auditLedger"
    | "runExecutionSource"
    | "runDispatch"
    | "authorizationStore"
    | "capabilityStore"
    | "threadArtifacts"
    | "actionLedger"
  >;
  readonly authority: () => CapabilityInvocationAuthority;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly automaticReview?: AutomaticActionReviewPort;
  readonly workspaceAuto?: WorkspaceAutoAuthorization;
  readonly trialDrafts?: WorkspaceAutoAuthorization;
  readonly inTrial?: (runId: string) => Promise<boolean>;
  readonly fileChangeAsker?: () => FileChangeAsker | undefined;
  readonly fileChangeNotes?: () =>
    | Pick<ProductionFileChangeNotes, "tell" | "tellUnsaved">
    | undefined;
  readonly hostWeb?: ProductionHostWeb;
  readonly computer?: ProductionComputerTools;
  readonly externalTag?: () => Promise<ExternalRedactionOptions["tag"]>;
  readonly threadTitle?: (threadId: string) => Promise<string | null>;
}): ProductionFileReadServices {
  const { configuration, repository, clock, ids } = options;
  const approvalDisplay = createApprovalDisplayBuilder({
    ...(options.threadTitle ? { threadTitle: options.threadTitle } : {}),
    ...(configuration.runPolicy?.approvalBodyPreviewCharacters
      ? { maximumCharacters: configuration.runPolicy.approvalBodyPreviewCharacters }
      : {}),
  });
  const capabilities = repository.capabilityStore(configuration.ownerId, configuration.agentId);
  const policy = new ActionPolicyService({
    store: repository.authorizationStore(),
    capabilities: {
      inspect: async (ref) => {
        const configured = configuredRouteCapabilityFacts(configuration.runPolicy, ref);
        if (configured) return configured;
        const record = await capabilities.get(ref);
        const manifest = record?.declaration as CapabilityManifest | undefined;
        return record && manifest?.manifestVersion === "capability.v2"
          ? { lifecycle: record.lifecycle, manifest }
          : undefined;
      },
    },
    policy: { version: "file-read.v1", rules: [] },
    clock,
    ids,
    ...(options.automaticReview ? { automaticReview: options.automaticReview } : {}),
  });
  const searchAuthorization = new PublicSearchAuthorization({
    configuration,
    repository,
    clock,
    ids,
    authority: () => options.authority().lease,
  });
  const handles = new CapabilityHandleService({ store: capabilities, clock, ids });
  const webMemory =
    configuration.runPolicy?.publicSearch || configuration.runPolicy?.publicFetch
      ? new WebToolMemory({ now: () => Date.parse(clock.now()) })
      : undefined;
  const providerSecretBindings = (
    secrets: NonNullable<NonNullable<RunPolicyConfiguration["publicSearch"]>["providerSecrets"]>,
  ): readonly WebProviderSecretBinding[] =>
    Object.entries(secrets).map(([provider, secretRef]) => {
      const reference = configuration.secretReferences.find(({ ref }) => ref === secretRef);
      if (!reference) throw new Error("WEB_PROVIDER_SECRET_UNAVAILABLE");
      return {
        provider: provider as WebProviderId,
        secretRef: reference.ref,
        secretVersion: reference.version,
        purpose: reference.purpose,
      };
    });
  const directoryGrant: ProductionFileReadServices["directoryGrant"] = async ({ id, hostId }) => {
    const stored = await repository.readScopedState(
      configuration.ownerId,
      configuration.agentId,
      hostDirectoryGrantStateKey(id),
    );
    const grant = stored?.value as unknown as HostDirectoryGrant | undefined;
    return stored && grant?.id === id && grant.hostId === hostId
      ? { revision: stored.revision, grant }
      : undefined;
  };
  return {
    ...(options.computer ? { computer: options.computer } : {}),
    ...(options.computer?.files
      ? {
          fileChanges: new ProductionFileChanges({
            scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
            store: repository.threadArtifacts(),
            ledger: repository.actionLedger(),
            ids,
            now: () => clock.now(),
            ...(options.fileChangeAsker
              ? {
                  ask: async (request) => {
                    const ask = options.fileChangeAsker?.();
                    return ask ? ask(request) : null;
                  },
                }
              : {}),
            notes: {
              tell: async (runId, threadId) =>
                (await options.fileChangeNotes?.()?.tell(runId, threadId)) ?? 0,
              tellUnsaved: async (runId, threadId, paths) =>
                options.fileChangeNotes?.()?.tellUnsaved(runId, threadId, paths),
            },
            outsideRun: async (runId) =>
              externalEventOrigin(
                await repository
                  .runExecutionSource(configuration.ownerId, configuration.agentId)
                  .read(runId as RunId),
              ) !== null,
          }),
        }
      : {}),
    ...(webMemory && options.hostWeb ? { hostWeb: options.hostWeb } : {}),
    ...(webMemory ? { webMemory } : {}),
    keptFile: (nameEnds) =>
      keptFilePath(
        repository.threadArtifacts(),
        { ownerId: configuration.ownerId, agentId: configuration.agentId },
        nameEnds,
      ),
    ...(options.externalTag ? { externalTag: options.externalTag } : {}),
    binding: async (call) => {
      const coding = configuration.runPolicy?.coding;
      const route = coding?.enabledTools.some(
        (tool) => `${coding.capabilityRef}.${tool}` === call.capabilityRef,
      )
        ? coding
        : call.capabilityRef ===
            `${configuration.runPolicy?.publicSearch?.capabilityRef}.web_search`
          ? configuration.runPolicy?.publicSearch
          : call.capabilityRef ===
              `${configuration.runPolicy?.publicFetch?.capabilityRef}.web_fetch`
            ? configuration.runPolicy?.publicFetch
            : configuration.runPolicy?.fileRead;
      const context = call.context;
      if (!route || !context?.threadId) return undefined;
      const authority = options.authority();
      const claim = context.executionLease;
      if (
        claim.deploymentId !== authority.product.deploymentId ||
        claim.authorityEpoch !== authority.product.authorityEpoch ||
        claim.fencingToken !== authority.product.fencingToken ||
        claim.authorityLeaseId !== authority.lease.leaseId ||
        claim.authorityFencingToken !== authority.lease.fencingToken ||
        route.workerInstanceId !== authority.workerInstanceId
      )
        return undefined;
      await repository
        .runDispatch(
          configuration.ownerId,
          configuration.agentId,
          authority.product,
          authority.lease,
          claim.consumerId,
        )
        .assertHeld({
          runId: call.runId,
          executionLeaseId: claim.executionLeaseId,
          expectedLeaseRevision: claim.expectedLeaseRevision,
        });
      const source = await repository
        .runExecutionSource(configuration.ownerId, configuration.agentId)
        .read(call.runId);
      if (
        !source ||
        source.runId !== call.runId ||
        source.ownerId !== configuration.ownerId ||
        source.agentId !== configuration.agentId ||
        source.threadId !== context.threadId
      )
        return undefined;
      const model = configuration.modelDescriptors.find(
        ({ ref, role }) => ref === context.modelRef && role !== "embedding",
      );
      if (!model || !isModelVisible(call.dataClassification)) return undefined;
      const common = {
        hostId: route.hostId,
        workerInstanceId: route.workerInstanceId,
        capabilityRef: route.capabilityRef,
        capabilityVersion: route.capabilityVersion,
        maximumBytes: route.maximumBytes,
        threadId: context.threadId,
        modelRef: context.modelRef,
        modelIdentity: configuredModelDisclosureIdentity(model),
        ...("providers" in route && route.providers ? { providers: route.providers } : {}),
        ...("providerSecrets" in route && route.providerSecrets
          ? { providerSecrets: providerSecretBindings(route.providerSecrets) }
          : {}),
      };
      if ("scopeSource" in route && route.scopeSource === "private_temp") {
        if (
          (route !== configuration.runPolicy?.publicFetch ||
            call.capabilityRef !== `${route.capabilityRef}.web_fetch`) &&
          (route !== configuration.runPolicy?.publicSearch ||
            call.capabilityRef !== `${route.capabilityRef}.web_search`)
        )
          return undefined;
        return { ...common, revision: 1, grant: null };
      }
      if (!("grantId" in route)) return undefined;
      const granted = await directoryGrant({ id: route.grantId, hostId: route.hostId });
      return granted && { ...common, ...granted };
    },
    directoryGrant,
    approvalDisplay,
    authorize: async (intent, signal, display, tellFirst) => {
      signal?.throwIfAborted();
      const trial = (await options.inTrial?.(intent.runId)) ?? false;
      await searchAuthorization.authorize(intent);
      await (trial ? options.trialDrafts : options.workspaceAuto)?.authorize(intent);
      return policy.evaluate(intent, {
        uiAvailable: true,
        mayAsk: !trial,
        approvalExpiresAt: intent.expiresAt,
        ...(display ? { display } : {}),
        ...(tellFirst ? { tellFirst } : {}),
        ...(signal ? { signal } : {}),
      });
    },
    commitDispatch: (permission, dispatchRef) => policy.commitDispatch(permission, dispatchRef),
    issue: (input) => handles.issue(input),
  };
}
