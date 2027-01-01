import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { ModelInvocationAdmissionResolver } from "@himawari-agent/application";
import {
  claimFromRunExecutionLease,
  OwnerScreenBook,
  OwnerTimeZoneBook,
  type ProductConfiguration,
} from "@himawari-agent/application";
import { sqliteLibraryVersion } from "@himawari-agent/persistence-sqlite";
import {
  DeviceActionHub,
  DeviceNotificationHub,
  DevicePresence,
  failureReason,
  JsonFileConfigurationPort,
  type LocalOnnxEmbeddingRuntime,
  parseServiceArguments,
  type RuntimeHealthModel,
  readAccountDeletion,
  readAuthorityFile,
  SERVICE_RUNTIME_ERROR_CODES,
  stableErrorCode,
  ThreadSignalHub,
  writeAuthorityFile,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { type ClosedAccountRuntime, startClosedAccountRuntime } from "./closed-account-runtime.js";
import { startEventLoopStallMonitor } from "./event-loop-stall-monitor.js";
import { heardInCalls, LiveCalls, ownerWordsIn } from "./live-calls.js";
import { MAC_PRESENCE_WINDOW_SECONDS, MacPlacement } from "./mac-placement.js";
import { PhoneRequests } from "./phone-requests.js";
import { createProductionAuthorityLifecycle } from "./production-authority-lifecycle.js";
import { createProductionLocalEmbeddingRuntime } from "./production-memory-composition.js";
import { ProductionModelCatalog } from "./production-model-catalog.js";
import { resolveConfiguredModelDescriptorSet } from "./production-model-composition.js";
import { expandConfigurationWithConnectedModels } from "./production-model-connections.js";
import { flushSensitiveInterceptions } from "./production-model-egress.js";
import { PushPresence } from "./production-push-outbox.js";
import { ProductionServiceLifecycle } from "./production-service-lifecycle.js";
import { SERVICE_SPEED_INTERVAL_MS, ServiceSpeedBook } from "./service-speed.js";
import {
  STARTUP_RETRY_DELAY_MS,
  takeOverStateRoot,
  writeStartupStep,
} from "./state-root-takeover.js";
import { startCompositions } from "./tenant-compositions.js";
import { startDurableMemory } from "./tenant-durable-memory.js";
import { startFailureIsolation } from "./tenant-failure-isolation.js";
import { startHandover } from "./tenant-handover.js";
import { startMachineSamples } from "./tenant-machine-samples.js";
import { startModelChoice } from "./tenant-model-choice.js";
import { startOwnerServices } from "./tenant-owner-services.js";
import type { AgentServiceDependencies, StartTenantRuntimeInput } from "./tenant-runtime-input.js";
import { TENANT_STOP_ORDER, type TenantContext, type TenantParts } from "./tenant-runtime-parts.js";
import {
  AGENT_SERVICE_ERROR_CODES,
  configuredPayloadProtector,
  hostModelSources,
  isDeterministicOnly,
  modelCatalogFor,
  productionClock,
  productionIds,
} from "./tenant-runtime-support.js";
import { startState } from "./tenant-state.js";
import { startWorkspace } from "./tenant-workspace.js";

const AUTHORITY_LEASE_DURATION_MS = 30_000;
const AGENT_SERVICE_STANDBY_VARIABLE = "HIMAWARI_AGENT_STANDBY";
const AUTHORITY_RENEWAL_INTERVAL_MS = 10_000;

function configuredEmbedding(configuration: ProductConfiguration) {
  const descriptor = configuration.modelDescriptors.find(({ role }) => role === "embedding");
  if (!descriptor || descriptor.role !== "embedding") {
    throw new Error(AGENT_SERVICE_ERROR_CODES.MODEL_PATH_UNSUPPORTED);
  }
  return descriptor;
}

type AgentAuthorityRecord = Awaited<ReturnType<typeof readAuthorityFile>>;

function sameConfiguredAuthority(
  authority: AgentAuthorityRecord,
  configuration: ProductConfiguration,
): boolean {
  return (
    authority.status === "active" &&
    authority.id === configuration.deploymentId &&
    authority.ownerId === configuration.ownerId &&
    authority.agentId === configuration.agentId
  );
}

async function warmUpLocalEmbedding(
  runtime: LocalOnnxEmbeddingRuntime | null,
  output: NodeJS.WritableStream,
  errorOutput: NodeJS.WritableStream,
): Promise<void> {
  try {
    await runtime?.warmUp();
    writeStartupStep(output, "memory-embedding-warm");
  } catch (error) {
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "memory.embedding_warm_up_failed",
      code: stableErrorCode(error),
      ...failureReasonField(error),
    });
  }
}

async function claimAuthorityWhenFree(
  lifecycle: ReturnType<typeof createProductionAuthorityLifecycle>,
): Promise<void> {
  const deadline = Date.now() + AUTHORITY_LEASE_DURATION_MS + AUTHORITY_RENEWAL_INTERVAL_MS;
  for (;;) {
    try {
      await lifecycle.start();
      return;
    } catch (error) {
      if (stableErrorCode(error) !== "PORT_CONFLICT" || Date.now() >= deadline) throw error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, STARTUP_RETRY_DELAY_MS));
  }
}

function lossCode(error: unknown): string {
  const code = stableErrorCode(error);
  return code === SERVICE_RUNTIME_ERROR_CODES.STARTUP_FAILED ? "AUTHORITY_LOSS_CODE_UNKNOWN" : code;
}

function failureReasonField(error: unknown): { reason?: string } {
  const reason = failureReason(error);
  return reason === undefined ? {} : { reason };
}

type Termination =
  | { readonly kind: "signal"; readonly signal: "SIGINT" | "SIGTERM" }
  | { readonly kind: "authority-loss" }
  | { readonly kind: "account-closed" | "account-restored" };

const ACCOUNT_SWITCH_DELAY_MS = 1000;

const TERMINATION_SIGNALS = {
  "authority-loss": "AUTHORITY_LOST",
  "account-closed": "ACCOUNT_CLOSED",
  "account-restored": "ACCOUNT_RESTORED",
} as const;

function waitForTermination(ending: Promise<Termination>): Promise<Termination> {
  return new Promise((resolve) => {
    const keepAlive = setInterval(() => undefined, 60_000);
    let settled = false;
    const settle = (result: Termination) => {
      if (settled) return;
      settled = true;
      clearInterval(keepAlive);
      process.off("SIGINT", onInterrupt);
      process.off("SIGTERM", onTerminate);
      resolve(result);
    };
    const onInterrupt = () => settle({ kind: "signal", signal: "SIGINT" });
    const onTerminate = () => settle({ kind: "signal", signal: "SIGTERM" });
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    void ending.then(settle);
  });
}

export interface TenantRuntimeHandle {
  readonly tenantId: string;
  readonly listenPath: string | undefined;
  readonly listenPort: number | undefined;
  readonly health: RuntimeHealthModel | undefined;
  stop(timeoutMs?: number): Promise<void>;
  onAuthorityLost(handler: (error: unknown) => void): void;
}

export const TENANT_RUNTIME_ERROR_CODES = Object.freeze({
  STOP_TIMEOUT: "TENANT_RUNTIME_STOP_TIMEOUT",
} as const);

export async function runAgentService(
  arguments_: readonly string[],
  output: NodeJS.WritableStream = process.stdout,
  errorOutput: NodeJS.WritableStream = process.stderr,
  dependencies: AgentServiceDependencies = {},
): Promise<number> {
  let handle: TenantRuntimeHandle | undefined;
  let closed: ClosedAccountRuntime | undefined;
  try {
    const args = parseServiceArguments(arguments_);
    const loadedConfiguration = await new JsonFileConfigurationPort(args.configurationPath).load();
    const sources = dependencies.secretSources ?? hostModelSources(loadedConfiguration);
    const account = await readAccountDeletion(loadedConfiguration.stateRoot);
    let end: (termination: Termination) => void = () => undefined;
    const ending = new Promise<Termination>((resolve) => {
      end = resolve;
    });
    const switchAccount = (kind: "account-closed" | "account-restored") => () => {
      setTimeout(() => end({ kind }), ACCOUNT_SWITCH_DELAY_MS);
    };
    if (account.closing) {
      closed = await startClosedAccountRuntime({
        configuration: loadedConfiguration,
        protector: configuredPayloadProtector(loadedConfiguration, sources),
        resolveSecret: (ref, version) => sources.provider.resolve(ref, version),
        clock: productionClock(),
        ids: productionIds(),
        output,
        errorOutput,
        standby: process.env[AGENT_SERVICE_STANDBY_VARIABLE] === "1",
        onRestored: switchAccount("account-restored"),
      });
      const termination = await waitForTermination(ending);
      writeServiceDiagnostic(output, {
        component: "agent-service",
        event: "service.draining",
        signal:
          termination.kind === "signal"
            ? termination.signal
            : TERMINATION_SIGNALS[termination.kind],
      });
      await closed.stop();
      writeServiceDiagnostic(output, { component: "agent-service", event: "service.stopped" });
      return termination.kind === "signal" ? 0 : 1;
    }
    const connectedModels = await expandConfigurationWithConnectedModels(loadedConfiguration, {
      resolveSecret: (secretRef, secretVersion) =>
        sources.provider.resolve(secretRef, secretVersion),
      onDiagnostic: (event) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          ...event,
        }),
    });
    const started = await startTenantRuntime({
      tenantId: connectedModels.configuration.ownerId,
      configuration: connectedModels.configuration,
      connectedModels,
      sources,
      output,
      errorOutput,
      dependencies,
      standby: process.env[AGENT_SERVICE_STANDBY_VARIABLE] === "1",
      onAccountClosed: switchAccount("account-closed"),
    });
    handle = started;
    let lossError: unknown;
    started.onAuthorityLost((error) => {
      lossError = error;
      end({ kind: "authority-loss" });
    });
    const termination = await waitForTermination(ending);
    const signal =
      termination.kind === "signal" ? termination.signal : TERMINATION_SIGNALS[termination.kind];
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.draining",
      signal,
      ...(termination.kind === "authority-loss" ? { code: lossCode(lossError) } : {}),
    });
    await started.stop();
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.stopped",
    });
    return termination.kind === "signal" ? 0 : 1;
  } catch (error) {
    await handle?.stop().catch(() => undefined);
    await closed?.stop().catch(() => undefined);
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "service.failed",
      code: stableErrorCode(error),
      ...failureReasonField(error),
    });
    return 1;
  }
}

function startingParts(): TenantParts {
  return {
    phoneRequests: new PhoneRequests(),
    modelCatalogEntries: [],
    generationDescriptors: [],
    authorityLost: false,
    authorityLossError: undefined,
  };
}

export async function startTenantRuntime(
  input: StartTenantRuntimeInput,
): Promise<TenantRuntimeHandle> {
  const { output, errorOutput, sources } = input;
  const parts = startingParts();
  const modelCatalog = new ProductionModelCatalog({
    initial: { ...input.connectedModels, configuration: input.configuration },
    apply: async (next) => {
      const composition = parts.modelComposition;
      if (composition === undefined) return;
      const generation = resolveConfiguredModelDescriptorSet(next.configuration).generation;
      await composition.composition.replaceDescriptors(generation);
      parts.generationDescriptors = generation;
      parts.modelCatalogEntries = await modelCatalogFor(
        composition.composition.piModels,
        generation,
        next,
      );
    },
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "magpie-models.refresh_failed",
        code: stableErrorCode(error),
      }),
  });
  const configuration = modelCatalog.configuration;
  const dependencies = input.dependencies ?? {};
  const lifecycle = new ProductionServiceLifecycle({
    order: TENANT_STOP_ORDER,
    onStuck: (step) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "service.stop_step_stuck",
        ...step,
      }),
    onFailed: ({ resource, phase, error }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "service.stop_step_failed",
        resource,
        phase,
        code: stableErrorCode(error),
        ...failureReasonField(error),
      }),
  });
  const threadSignals = new ThreadSignalHub();
  const deviceActionHub = new DeviceActionHub();
  const deviceNotificationHub = new DeviceNotificationHub();
  const devicePresence = new DevicePresence();
  const macPlacement = new MacPlacement({
    hub: deviceNotificationHub,
    presence: devicePresence,
    windowMilliseconds: () => MAC_PRESENCE_WINDOW_SECONDS * 1000,
    nowMilliseconds: () => Date.parse(productionClock().now()),
  });
  const authorityLoss = new Promise<void>((resolve) => {
    parts.resolveAuthorityLoss = resolve;
  });
  const failRuntime = (error: unknown, phase?: string) => {
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "runtime.failed",
      code: stableErrorCode(error),
      ...(phase === undefined ? {} : { phase }),
    });
    parts.health?.setAuthorityActive(false);
    parts.authorityLost = true;
    parts.authorityLossError = error;
    parts.resolveAuthorityLoss?.();
  };
  const runtimeTimers = new Set<NodeJS.Timeout>();
  const mainThreadDelay = monitorEventLoopDelay();
  mainThreadDelay.enable();
  const speed = new ServiceSpeedBook(undefined, mainThreadDelay);
  const speedTimer = setInterval(
    () =>
      writeServiceDiagnostic(output, {
        component: "agent-service",
        event: "service.speed",
        ...speed.startOver(),
      }),
    SERVICE_SPEED_INTERVAL_MS,
  );
  speedTimer.unref();
  runtimeTimers.add(speedTimer);
  lifecycle.register({
    name: "runtime-timers",
    stopAccepting: () => {
      for (const timer of runtimeTimers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
      runtimeTimers.clear();
    },
    close: () => undefined,
  });
  const egressReviewing = new AbortController();
  lifecycle.register({
    name: "egress-review",
    close: () => egressReviewing.abort(),
  });
  try {
    const opened = await startState({ configuration, sources, input, output, errorOutput, speed });
    lifecycle.register({ name: "repository", close: () => opened.repository.close() });
    lifecycle.register({
      name: "sensitive-interceptions",
      close: () => flushSensitiveInterceptions(opened.repository),
    });
    const standbyEmbedding =
      input.standby === true && !isDeterministicOnly(configuration)
        ? createProductionLocalEmbeddingRuntime(configuration)
        : null;
    if (standbyEmbedding)
      lifecycle.register({ name: "standby-embedding", close: () => standbyEmbedding.close() });
    if (input.standby === true) {
      void warmUpLocalEmbedding(standbyEmbedding, output, errorOutput);
      await takeOverStateRoot({ repository: opened.repository, output });
    }
    writeStartupStep(output, "state-opened");
    const ownerOfCalls = { ownerId: configuration.ownerId, agentId: configuration.agentId };
    const liveCalls = new LiveCalls({
      heardInCalls: (runId) =>
        heardInCalls(opened.repository.threadRepository(), ownerOfCalls, runId),
      ownerWordsIn: (threadId, runId) =>
        ownerWordsIn(opened.repository.threadRepository(), ownerOfCalls, threadId, runId),
    });
    const ownerAddresses = async () => (await parts.proactive?.connectedMailAddresses()) ?? [];
    const pushPresence = new PushPresence((clientId, at) =>
      devicePresence.idle(
        clientId.replace(/^device:/u, ""),
        at,
        MAC_PRESENCE_WINDOW_SECONDS * 1_000,
      ),
    );
    const clock = productionClock();
    const ids = productionIds();
    const authorityLifecycle = createProductionAuthorityLifecycle({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      deploymentId: configuration.deploymentId,
      deployment: opened.repository.deploymentAuthorityPort(),
      leases: opened.repository.authorityLeasePort(clock),
      clock,
      leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
      mirror: {
        read: () => readAuthorityFile(opened.layout),
        write: (deployment) => writeAuthorityFile(opened.layout, deployment),
      },
      onLost: (error, details) => {
        parts.health?.setAuthorityActive(false);
        parts.authorityLost = true;
        parts.authorityLossError = error;
        parts.resolveAuthorityLoss?.();
        try {
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "authority.lost",
            code: lossCode(error),
            ...(details?.msSinceLastRenewal == null
              ? {}
              : { msSinceLastRenewal: details.msSinceLastRenewal }),
            leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
            renewalIntervalMs: AUTHORITY_RENEWAL_INTERVAL_MS,
          });
        } catch {}
      },
    });
    lifecycle.register({ name: "authority", close: () => authorityLifecycle.stop() });

    await claimAuthorityWhenFree(authorityLifecycle);
    writeStartupStep(output, "authority-claimed");
    const handover = await startHandover({ ...opened, clock, configuration, errorOutput });
    startMachineSamples({ ...opened, configuration, errorOutput, clock, runtimeTimers, lifecycle });
    const isolation = startFailureIsolation({
      configuration,
      parts,
      authorityLifecycle,
      errorOutput,
      lifecycle,
    });
    authorityLifecycle.startAutomaticRenewal(AUTHORITY_RENEWAL_INTERVAL_MS);
    const stallMonitor = startEventLoopStallMonitor({
      thresholdMs: Math.floor(AUTHORITY_RENEWAL_INTERVAL_MS / 10),
      report: ({ stalledMs, thresholdMs }) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "event_loop.stalled",
          stalledMs,
          thresholdMs,
          leaseDurationMs: AUTHORITY_LEASE_DURATION_MS,
        }),
    });
    lifecycle.register({
      name: "event-loop-stall-monitor",
      stopAccepting: () => stallMonitor.stop(),
      close: () => undefined,
    });
    const claimedAuthority = await readAuthorityFile(opened.layout);
    const authority = authorityLifecycle.authorityFence();
    const authorityLease = authorityLifecycle.authorityLease();
    if (
      !sameConfiguredAuthority(claimedAuthority, configuration) ||
      claimedAuthority.authorityEpoch !== authority.authorityEpoch ||
      claimedAuthority.fencingToken !== authority.fencingToken
    ) {
      throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
    }
    const ownerScreens = new OwnerScreenBook();
    const ownerTimeZone = await OwnerTimeZoneBook.open({
      store: opened.repository.ownerTimeZones(),
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    });
    const agentServiceBootId = `agent-service-boot:${randomUUID()}`;
    const recovery = await opened.repository.startupRecovery({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      authority: {
        deploymentId: configuration.deploymentId,
        authorityEpoch: authority.authorityEpoch,
        fencingToken: authority.fencingToken,
      },
      authorityLease: {
        leaseId: authorityLease.leaseId,
        fencingToken: authorityLease.fencingToken,
      },
    });
    const embedding = configuredEmbedding(configuration);
    const currentRunExecutionLease = async (
      runId: Parameters<ModelInvocationAdmissionResolver>[0]["runId"],
    ) => {
      const lease = await opened.repository
        .runDispatch(
          configuration.ownerId,
          configuration.agentId,
          authority,
          {
            leaseId: authorityLease.leaseId,
            fencingToken: authorityLease.fencingToken,
          },
          agentServiceBootId,
        )
        .currentExecutionLease?.({ runId });
      if (!lease) throw new Error("AUTOMATIC_REVIEW_LEASE_UNAVAILABLE");
      return claimFromRunExecutionLease(lease);
    };
    const modelChoice = await startModelChoice({
      configuration,
      sources,
      clock,
      errorOutput,
      modelCatalog,
      parts,
      ownerTimeZone,
      currentRunExecutionLease,
      repository: opened.repository,
    });
    const composed = await startCompositions({
      ...opened,
      ...modelChoice,
      configuration,
      dependencies,
      sources,
      parts,
      lifecycle,
      standbyEmbedding,
      errorOutput,
      currentRunExecutionLease,
      clock,
      ids,
    });
    const workspace = await startWorkspace({
      authorityLifecycle,
      authority,
      authorityLease,
      configuration,
      clock,
      ids,
      output,
      sources,
      errorOutput,
      parts,
      repository: opened.repository,
      automaticReview: composed.automaticReview,
    });
    if (parts.authorityLost || !authorityLifecycle.isAccepting()) {
      throw parts.authorityLossError ?? new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_LOST);
    }
    const ownerMemory = await startDurableMemory({
      ...opened,
      configuration,
      parts,
      agentServiceBootId,
      clock,
      authorityLifecycle,
      errorOutput,
      lifecycle,
      memoryComposition: composed.memoryComposition,
      failureIsolation: isolation.failureIsolation,
    });
    let boundListenPort: number | undefined;
    let boundListenPath: string | undefined;
    if (opened.webEnabled) {
      const { modelComposition, memoryComposition } = composed;
      const { durableMemory } = ownerMemory;
      if (!modelComposition || !memoryComposition || !durableMemory || !opened.protector)
        throw new Error("PUBLIC_RUNTIME_DEPENDENCY_MISSING");
      const payloads = opened.repository.payloadStore(configuration.ownerId, configuration.agentId);
      const tenant: TenantContext = {
        authorityLifecycle,
        clock,
        configuration,
        errorOutput,
        ids,
        lifecycle,
        output,
        ownerTimeZone,
        parts,
        payloads,
        protector: opened.protector,
        repository: opened.repository,
        runtimeTimers,
        sources,
      };
      const http = await startOwnerServices(tenant, {
        authority,
        liveCalls,
        authorityLease,
        modelComposition,
        memoryComposition,
        workspace,
        durableMemory,
        modelChoice,
        threadSignals,
        deviceActionHub,
        pushPresence,
        ownerScreens,
        egressReviewing,
        ownerAddresses,
        ownerMemory,
        macPlacement,
        modelCatalog,
        isolation,
        handover,
        agentServiceBootId,
        failRuntime,
        opened,
        composed,
        input,
        deviceNotificationHub,
        devicePresence,
        speed,
      });
      const listenSocketPath =
        input.listen?.kind === "unix" ? input.listen.path : configuration.http?.listenSocketPath;
      if (listenSocketPath !== undefined) {
        boundListenPath = listenSocketPath;
      } else {
        const listenAddress = http.app.server.address();
        if (listenAddress === null || typeof listenAddress === "string")
          throw new Error("HTTP_LISTENER_ADDRESS_UNAVAILABLE");
        boundListenPort = listenAddress.port;
      }
    } else {
      lifecycle.ready();
    }
    writeServiceDiagnostic(output, {
      component: "agent-service",
      event: "service.ready",
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      fencingToken: authority.fencingToken,
      sqliteVersion: sqliteLibraryVersion(),
      publicMode: configuration.publicMode,
      ...(boundListenPort === undefined ? {} : { listenPort: boundListenPort }),
      ...(boundListenPath === undefined ? {} : { listenPath: boundListenPath }),
      unfinishedRuns: recovery.unfinishedRunKeys.length,
      pendingApprovals: recovery.pendingApprovalRequestIds.length,
      recoverableOccurrences: recovery.retryableJobOccurrenceIds.length,
      expiredWorkLeases: recovery.expiredWorkLeaseOccurrenceIds.length,
      blockedOccurrences: recovery.blockedOccurrenceIds.length,
      modelPath:
        composed.modelComposition === undefined ? "deterministic-descriptor-only" : "pi-production",
      memoryPath:
        composed.memoryComposition === undefined
          ? "deterministic-descriptor-only"
          : "memory-engine-production",
      embeddingDescriptorRef: composed.modelComposition?.descriptors.embedding.ref ?? embedding.ref,
      embeddingProvider:
        composed.memoryComposition?.descriptor.provider ??
        composed.modelComposition?.descriptors.embedding.provider ??
        embedding.provider,
      embeddingModel:
        composed.memoryComposition?.descriptor.model ??
        composed.modelComposition?.descriptors.embedding.model ??
        embedding.model,
      embeddingVersion:
        composed.memoryComposition?.descriptor.version ??
        composed.modelComposition?.descriptors.embedding.version ??
        embedding.version,
      embeddingDimensions:
        composed.memoryComposition?.descriptor.dimensions ??
        composed.modelComposition?.descriptors.embedding.dimensions ??
        embedding.dimensions,
    });
    parts.browserWarmth?.serviceStarted();
    let stopping: Promise<void> | undefined;
    return Object.freeze({
      tenantId: input.tenantId,
      listenPath: boundListenPath,
      listenPort: boundListenPort,
      health: parts.health,
      stop: (timeoutMs?: number): Promise<void> => {
        stopping ??= lifecycle.shutdown();
        const shutdown = stopping;
        if (timeoutMs === undefined) return shutdown;
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Object.assign(new Error(TENANT_RUNTIME_ERROR_CODES.STOP_TIMEOUT), {
                  code: TENANT_RUNTIME_ERROR_CODES.STOP_TIMEOUT,
                }),
              ),
            timeoutMs,
          );
        });
        return Promise.race([shutdown, deadline]).finally(() => clearTimeout(timer));
      },
      onAuthorityLost: (handler: (error: unknown) => void) => {
        void authorityLoss.then(() => {
          try {
            handler(parts.authorityLossError);
          } catch (error) {
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "authority.lost_handler_failed",
              code: stableErrorCode(error),
            });
          }
        });
      },
    } satisfies TenantRuntimeHandle);
  } catch (error) {
    await lifecycle.shutdown().catch(() => undefined);
    throw error;
  }
}
