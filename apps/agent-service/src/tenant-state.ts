import path from "node:path";
import type { ProductConfiguration } from "@himawari-agent/application";
import {
  inspectDeploymentAuthorityReadOnly,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  initializeStateRoot,
  type MacOsKeychainProviderSecretSource,
  type MacOsKeychainSecretSource,
  readAuthorityFile,
  readMigrationRehearsal,
  SERVICE_RUNTIME_ERROR_CODES,
  type SystemdCredentialSecretSource,
  type SystemdProviderSecretSource,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { recordInCurrentRun } from "./production-run-timing.js";
import type { ServiceSpeedBook } from "./service-speed.js";
import { sampleStuckWrite } from "./stuck-write-sample.js";
import type { StartTenantRuntimeInput } from "./tenant-runtime-input.js";
import {
  AGENT_SERVICE_ERROR_CODES,
  configuredPayloadProtector,
  isDeterministicOnly,
} from "./tenant-runtime-support.js";

const SLOW_CHECKPOINT_MILLISECONDS = 100;

export interface StateNeeds {
  readonly configuration: ProductConfiguration;
  readonly sources:
    | Readonly<{ provider: MacOsKeychainProviderSecretSource; keys: MacOsKeychainSecretSource }>
    | Readonly<{ provider: SystemdProviderSecretSource; keys: SystemdCredentialSecretSource }>;
  readonly input: StartTenantRuntimeInput;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
  readonly speed: ServiceSpeedBook;
}

export async function startState({
  configuration,
  sources,
  input,
  output,
  errorOutput,
  speed,
}: StateNeeds) {
  const webEnabled =
    configuration.publicMode ||
    (configuration.identity?.kind === "built-in" && Boolean(configuration.http));
  if (
    webEnabled &&
    (!configuration.runPolicy ||
      !configuration.http ||
      !configuration.identity ||
      isDeterministicOnly(configuration))
  )
    throw new Error(SERVICE_RUNTIME_ERROR_CODES.PUBLIC_MODE_INCOMPLETE);
  const runStopTimeoutMs = configuration.deadlines.providerRequestMs + 30000;
  const protector = configuredPayloadProtector(configuration, sources);
  const layout = await initializeStateRoot(configuration.stateRoot, configuration.runtimeDirectory);
  const authorityFile = await readAuthorityFile(layout);
  if (authorityFile.status !== "active") {
    throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_INACTIVE);
  }
  if (
    authorityFile.id !== configuration.deploymentId ||
    authorityFile.ownerId !== configuration.ownerId ||
    authorityFile.agentId !== configuration.agentId
  ) {
    throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
  }
  const persistedAuthority = inspectDeploymentAuthorityReadOnly(
    path.join(layout.data, "product.sqlite"),
    configuration.deploymentId,
  );
  if (
    persistedAuthority.ownerId !== authorityFile.ownerId ||
    persistedAuthority.agentId !== authorityFile.agentId ||
    persistedAuthority.status !== authorityFile.status ||
    persistedAuthority.transferId !== authorityFile.transferId
  ) {
    throw new Error(AGENT_SERVICE_ERROR_CODES.AUTHORITY_MISMATCH);
  }
  const repository = await SqliteProductStateRepository.open({
    standby: input.standby === true,
    stateRoot: configuration.stateRoot,
    databasePath: path.join(layout.data, "product.sqlite"),
    migrationRehearsal: () => readMigrationRehearsal(layout),
    onMigrated: (applied) =>
      writeServiceDiagnostic(output, {
        component: "agent-service",
        event: "startup.migrated",
        migrations: applied.map(({ id }) => id),
        runMs: Math.round(applied.reduce((sum, { milliseconds }) => sum + milliseconds, 0)),
      }),
    ...(input.shared?.extraReadThreadBudget
      ? { extraReadThreadBudget: input.shared.extraReadThreadBudget }
      : {}),
    onSlowOperation: (operation) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "sqlite.slow_operation",
        ...operation,
      }),
    onStuckWrite: (write) =>
      void sampleStuckWrite().then((machine) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sqlite.write_stuck",
          ...write,
          ...machine,
        }),
      ),
    onOperation: (timed) => {
      const { operation, queueWaitMs, runMs } = timed;
      speed.database(timed);
      recordInCurrentRun("db.queue", queueWaitMs);
      recordInCurrentRun("db.run", runMs);
      if (operation === "authority.renew")
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sqlite.authority_renew",
          queueWaitMs: Math.round(queueWaitMs),
          runMs: Math.round(runMs),
        });
    },
    onCheckpoint: (checkpoint) => {
      if (checkpoint.runMs >= SLOW_CHECKPOINT_MILLISECONDS || checkpoint.busy > 0)
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "sqlite.checkpoint",
          ...checkpoint,
        });
    },
    onCheckpointFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "sqlite.checkpoint_failed",
        code: String((error as { code?: unknown })?.code ?? "UNKNOWN"),
      }),
  });
  return { repository, layout, runStopTimeoutMs, protector, webEnabled };
}
