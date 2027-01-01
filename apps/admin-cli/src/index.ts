import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdtemp } from "node:fs/promises";
import path from "node:path";
import {
  type AppliedMigration,
  applyMigrations,
  bundledSchemaFingerprint,
  createVerifiedMigrationSnapshot,
  type GovernedDeletionObjectType,
  inspectSqliteDatabaseReadOnly,
  loadBundledMigrations,
  openQualifiedDatabase,
  readMigrationLedger,
  readSchemaIdentity,
  SqliteGovernedDeletionAdapter,
  SqliteProductStateRepository,
  SqliteRecoveryPointAdapter,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  JsonFileConfigurationPort,
  RestrictedSecretFileSource,
  readAuthorityFile,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { runDataCommand } from "./data-command.js";
import { runDiagnoseCommand } from "./diagnose-command.js";
import { runInitializeCommand } from "./initialize-command.js";
import { runMemoryCommand } from "./memory-command.js";
import { runPushCommand } from "./push-command.js";
import { runSignInCommand } from "./sign-in-command.js";
import { lockStoppedTarget } from "./stopped-target-lock.js";
import { runThreadCommand } from "./thread-command.js";
import { runWorkspaceCommand } from "./workspace-command.js";

export { runBackupPush } from "./backup-push-command.js";
export { runMagpiePush } from "./magpie-push-command.js";
export { runOutagePush, runTestPush } from "./outage-push-command.js";
export { runTestflightPush } from "./testflight-push-command.js";

export const adminCliWorkspace = {
  applicationKind: "offline-admin",
  networkListener: false,
} as const;

export const ADMIN_CLI_ERROR_CODES = Object.freeze({
  ARGUMENT_INVALID: "ADMIN_ARGUMENT_INVALID",
  CONFIRMATION_REQUIRED: "ADMIN_CONFIRMATION_REQUIRED",
  TARGET_NOT_STOPPED: "ADMIN_TARGET_NOT_STOPPED",
  DEPLOYMENT_MISSING: "ADMIN_DEPLOYMENT_MISSING",
} as const);

interface ParsedAdminCommand {
  readonly command:
    | "doctor"
    | "db.status"
    | "db.migrate"
    | "db.open-check"
    | "state.moved-away"
    | "backup.create"
    | "backup.verify"
    | "backup.restore"
    | "delete.trash"
    | "delete.restore"
    | "delete.inspect"
    | "delete.purge"
    | "delete.purge-expired";
  readonly configurationPath: string;
  readonly confirmation: string | null;
  readonly secretDirectory: string | null;
  readonly backupId: string | null;
  readonly target: string | null;
  readonly objectType: GovernedDeletionObjectType | null;
  readonly objectId: string | null;
  readonly asOf: string | null;
}

function parseArguments(arguments_: readonly string[]): ParsedAdminCommand {
  let command: ParsedAdminCommand["command"];
  let offset: number;
  if (arguments_[0] === "doctor") {
    command = "doctor";
    offset = 1;
  } else if (arguments_[0] === "db" && arguments_[1] === "status") {
    command = "db.status";
    offset = 2;
  } else if (arguments_[0] === "db" && arguments_[1] === "migrate") {
    command = "db.migrate";
    offset = 2;
  } else if (arguments_[0] === "db" && arguments_[1] === "open-check") {
    command = "db.open-check";
    offset = 2;
  } else if (arguments_[0] === "state" && arguments_[1] === "moved-away") {
    command = "state.moved-away";
    offset = 2;
  } else if (arguments_[0] === "backup" && arguments_[1] === "create") {
    command = "backup.create";
    offset = 2;
  } else if (arguments_[0] === "backup" && arguments_[1] === "verify") {
    command = "backup.verify";
    offset = 2;
  } else if (arguments_[0] === "backup" && arguments_[1] === "restore") {
    command = "backup.restore";
    offset = 2;
  } else if (arguments_[0] === "delete" && arguments_[1] === "trash") {
    command = "delete.trash";
    offset = 2;
  } else if (arguments_[0] === "delete" && arguments_[1] === "restore") {
    command = "delete.restore";
    offset = 2;
  } else if (arguments_[0] === "delete" && arguments_[1] === "inspect") {
    command = "delete.inspect";
    offset = 2;
  } else if (arguments_[0] === "delete" && arguments_[1] === "purge") {
    command = "delete.purge";
    offset = 2;
  } else if (arguments_[0] === "delete" && arguments_[1] === "purge-expired") {
    command = "delete.purge-expired";
    offset = 2;
  } else {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  const values = new Map<string, string>();
  for (let index = offset; index < arguments_.length; index += 2) {
    const name = arguments_[index];
    const value = arguments_[index + 1];
    if (!name?.startsWith("--") || !value || value.startsWith("--") || values.has(name)) {
      throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
    }
    values.set(name, value);
  }
  const common = ["--config"];
  const allowed =
    command === "db.migrate" || command === "state.moved-away"
      ? [...common, "--confirm"]
      : command === "backup.create"
        ? [...common, "--secret-dir", "--backup-id"]
        : command === "backup.verify"
          ? [...common, "--secret-dir", "--backup"]
          : command === "backup.restore"
            ? [...common, "--secret-dir", "--backup", "--target", "--confirm"]
            : command === "delete.purge-expired"
              ? [...common, "--as-of", "--confirm"]
              : command === "delete.inspect"
                ? [...common, "--type", "--id"]
                : command.startsWith("delete.")
                  ? [...common, "--type", "--id", "--confirm"]
                  : common;
  if (!values.has("--config") || [...values.keys()].some((key) => !allowed.includes(key))) {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  const requiresBackupId = command === "backup.verify" || command === "backup.restore";
  if (
    (command.startsWith("backup.") && !values.has("--secret-dir")) ||
    (requiresBackupId && !values.has("--backup")) ||
    (command === "backup.restore" && !values.has("--target"))
  ) {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  const deletionTypes = new Set(["thread", "run", "task", "memory", "payload"]);
  if (
    (command === "delete.purge-expired" && !values.has("--as-of")) ||
    (command.startsWith("delete.") &&
      command !== "delete.purge-expired" &&
      (!values.has("--type") ||
        !values.has("--id") ||
        !deletionTypes.has(values.get("--type") ?? ""))) ||
    ((command === "delete.trash" || command === "delete.restore") &&
      !["thread", "task", "memory"].includes(values.get("--type") ?? ""))
  ) {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  return Object.freeze({
    command,
    configurationPath: values.get("--config") as string,
    confirmation: values.get("--confirm") ?? null,
    secretDirectory: values.get("--secret-dir") ?? null,
    backupId: values.get("--backup") ?? values.get("--backup-id") ?? null,
    target: values.get("--target") ?? null,
    objectType: (values.get("--type") as GovernedDeletionObjectType | undefined) ?? null,
    objectId: values.get("--id") ?? null,
    asOf: values.get("--as-of") ?? null,
  });
}

function stateLayout(stateRoot: string, runtimeDirectory: string) {
  return Object.freeze({
    root: stateRoot,
    data: path.join(stateRoot, "data"),
    runtime: runtimeDirectory,
    cache: path.join(stateRoot, "cache"),
    payloadCiphertext: path.join(stateRoot, "data", "payload-ciphertext"),
    authorityFile: path.join(stateRoot, "authority.json"),
  });
}

async function directoryStatus(resourcePath: string): Promise<"available" | "missing" | "unsafe"> {
  const info = await lstat(resourcePath).catch(() => undefined);
  if (!info) return "missing";
  return info.isDirectory() && (info.mode & 0o077) === 0 ? "available" : "unsafe";
}

async function doctor(configurationPath: string) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  const layout = stateLayout(configuration.stateRoot, configuration.runtimeDirectory);
  const authority = await readAuthorityFile(layout).catch(() => undefined);
  const sqlite = await Promise.resolve()
    .then(() => inspectSqliteDatabaseReadOnly(path.join(layout.data, "product.sqlite")))
    .catch(() => undefined);
  const dependencies = Object.freeze({
    authority:
      authority?.status === "active" && authority.id === configuration.deploymentId
        ? "available"
        : "unavailable",
    schema: sqlite?.managed ? "available" : "unavailable",
    sqlite: sqlite?.quickCheck === "ok" ? "available" : "unavailable",
    payload: await directoryStatus(layout.payloadCiphertext),
    memory: await directoryStatus(configuration.memory.storagePath),
    identity: configuration.identity || configuration.publicMode ? "unavailable" : "not-required",
  });
  const ready = Object.entries(dependencies).every(
    ([name, status]) =>
      status === "available" || (name === "identity" && status === "not-required"),
  );
  return Object.freeze({
    schemaVersion: 1,
    command: "doctor",
    deploymentId: configuration.deploymentId,
    configurationSchema: configuration.schemaVersion,
    ready,
    dependencies,
  });
}

async function databaseStatus(configurationPath: string) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  const status = inspectSqliteDatabaseReadOnly(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
  );
  return Object.freeze({
    schemaVersion: 1,
    command: "db.status",
    deploymentId: configuration.deploymentId,
    ...status,
  });
}

async function openCheck(configurationPath: string) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  const databasePath = path.join(configuration.stateRoot, "data", "product.sqlite");
  const repository = await SqliteProductStateRepository.open({
    stateRoot: configuration.stateRoot,
    databasePath,
  });
  try {
    if (!(await repository.deploymentAuthorityPort().read(configuration.deploymentId)))
      throw new Error(ADMIN_CLI_ERROR_CODES.DEPLOYMENT_MISSING);
    await repository.readAuthorityRevision();
  } finally {
    await repository.close();
  }
  return Object.freeze({
    schemaVersion: 1,
    command: "db.open-check",
    deploymentId: configuration.deploymentId,
    ...inspectSqliteDatabaseReadOnly(databasePath),
  });
}

async function migrate(
  configurationPath: string,
  confirmation: string | null,
  output: NodeJS.WritableStream,
) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  writeServiceDiagnostic(output, {
    component: "admin-cli",
    event: "mutation.plan",
    action: "db.migrate",
    target: `deployment:${configuration.deploymentId}:product.sqlite`,
    stoppedServiceRequired: true,
    confirmation: "APPLY_MIGRATIONS",
  });
  if (confirmation !== "APPLY_MIGRATIONS") {
    throw new Error(ADMIN_CLI_ERROR_CODES.CONFIRMATION_REQUIRED);
  }
  const lock = await lockStoppedTarget(configuration.stateRoot);
  try {
    const migrations = await loadBundledMigrations();
    const database = openQualifiedDatabase(
      path.join(configuration.stateRoot, "data", "product.sqlite"),
    );
    try {
      const current = readMigrationLedger(database).at(-1)?.sequence ?? 0;
      let snapshot: Awaited<ReturnType<typeof createVerifiedMigrationSnapshot>> | undefined;
      if (current > 0 && current < migrations.length) {
        const directory = await mkdtemp(
          path.join(configuration.stateRoot, "data", "pre-migration-"),
        );
        snapshot = await createVerifiedMigrationSnapshot(
          database,
          path.join(directory, "product.sqlite"),
        );
        await chmod(snapshot.snapshotPath, 0o600);
      }
      const applied: AppliedMigration[] = [];
      const result = applyMigrations(database, migrations, {
        onApplied: (migration) => applied.push(migration),
        ...(snapshot ? { snapshot } : {}),
      });
      return Object.freeze({
        schemaVersion: 1,
        command: "db.migrate",
        deploymentId: configuration.deploymentId,
        currentSequence: result.currentSequence,
        appliedSequences: result.appliedSequences,
        applied,
        schemaFingerprint: readSchemaIdentity(database).fingerprint,
        snapshotPath: snapshot?.snapshotPath ?? null,
      });
    } finally {
      database.close();
    }
  } finally {
    await lock.release();
  }
}

async function movedAway(
  configurationPath: string,
  confirmation: string | null,
  output: NodeJS.WritableStream,
) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  writeServiceDiagnostic(output, {
    component: "admin-cli",
    event: "mutation.plan",
    action: "state.moved-away",
    target: `deployment:${configuration.deploymentId}`,
    stoppedServiceRequired: true,
    confirmation: "MOVED_AWAY",
  });
  if (confirmation !== "MOVED_AWAY") throw new Error(ADMIN_CLI_ERROR_CODES.CONFIRMATION_REQUIRED);
  const lock = await lockStoppedTarget(configuration.stateRoot);
  try {
    await lock.markMovedAway();
  } finally {
    await lock.release();
  }
  return Object.freeze({
    schemaVersion: 1,
    command: "state.moved-away",
    deploymentId: configuration.deploymentId,
  });
}

function requiredSecret(
  configuration: Awaited<ReturnType<JsonFileConfigurationPort["load"]>>,
  purpose: "backup-encryption" | "payload-encryption",
) {
  const matches = configuration.secretReferences.filter((secret) => secret.purpose === purpose);
  if (matches.length !== 1) throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  return matches[0] as (typeof matches)[number];
}

async function recoveryAdapter(configurationPath: string, secretDirectory: string) {
  const configuration = await new JsonFileConfigurationPort(configurationPath).load();
  const layout = stateLayout(configuration.stateRoot, configuration.runtimeDirectory);
  const authority = await readAuthorityFile(layout);
  if (
    authority.id !== configuration.deploymentId ||
    authority.ownerId !== configuration.ownerId ||
    authority.agentId !== configuration.agentId ||
    authority.status !== "active"
  ) {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  const source = new RestrictedSecretFileSource(secretDirectory);
  const backupKey = requiredSecret(configuration, "backup-encryption");
  const payloadKey = requiredSecret(configuration, "payload-encryption");
  const payloadProtector = new EnvelopePayloadProtector({
    keys: source,
    activeKey: {
      keyRef: payloadKey.ref,
      kekVersion: payloadKey.version,
      dekVersion: "dek-v1",
    },
  });
  const expectedSchemaSequence = (await loadBundledMigrations()).at(-1)?.sequence;
  if (!expectedSchemaSequence) throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  return Object.freeze({
    adapter: new SqliteRecoveryPointAdapter({
      stateRoot: configuration.stateRoot,
      databasePath: path.join(configuration.stateRoot, "data", "product.sqlite"),
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      deploymentId: configuration.deploymentId,
      authorityEpoch: authority.authorityEpoch,
      keys: source,
      backupKey: { ref: backupKey.ref, version: backupKey.version },
      payloadProtector,
      expectedSchemaSequence,
      expectedSchemaFingerprint: bundledSchemaFingerprint(),
    }),
  });
}

async function backupCommand(parsed: ParsedAdminCommand, output: NodeJS.WritableStream) {
  if (!parsed.secretDirectory) throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  const { adapter } = await recoveryAdapter(parsed.configurationPath, parsed.secretDirectory);
  if (parsed.command === "backup.create") {
    const backupId = parsed.backupId ?? `backup-${randomUUID()}`;
    const report = await adapter.createNamed(backupId);
    return Object.freeze({ outputSchemaVersion: 1, command: "backup.create", ...report });
  }
  if (!parsed.backupId) throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  const backupId = parsed.backupId;
  if (parsed.command === "backup.verify") {
    const report = await adapter.verifyNamed(backupId);
    return Object.freeze({ outputSchemaVersion: 1, command: "backup.verify", ...report });
  }
  if (!parsed.target) throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  const confirmation = `RESTORE_${backupId}`;
  writeServiceDiagnostic(output, {
    component: "admin-cli",
    event: "mutation.plan",
    action: "backup.restore",
    target: parsed.target,
    backupId,
    stoppedServiceRequired: true,
    confirmation,
  });
  if (parsed.confirmation !== confirmation) {
    throw new Error(ADMIN_CLI_ERROR_CODES.CONFIRMATION_REQUIRED);
  }
  const report = await adapter.restoreNamed(backupId, parsed.target);
  return Object.freeze({ outputSchemaVersion: 1, command: "backup.restore", ...report });
}

async function deletionCommand(parsed: ParsedAdminCommand, output: NodeJS.WritableStream) {
  const configuration = await new JsonFileConfigurationPort(parsed.configurationPath).load();
  const adapter = new SqliteGovernedDeletionAdapter({
    stateRoot: configuration.stateRoot,
    databasePath: path.join(configuration.stateRoot, "data", "product.sqlite"),
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
  });
  if (parsed.command === "delete.purge-expired") {
    if (!parsed.asOf || !Number.isFinite(Date.parse(parsed.asOf))) {
      throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
    }
    const confirmation = "PURGE_EXPIRED_TRASH";
    writeServiceDiagnostic(output, {
      component: "admin-cli",
      event: "mutation.plan",
      action: parsed.command,
      target: `trash:expired-before:${parsed.asOf}`,
      stoppedServiceRequired: true,
      confirmation,
    });
    if (parsed.confirmation !== confirmation) {
      throw new Error(ADMIN_CLI_ERROR_CODES.CONFIRMATION_REQUIRED);
    }
    const reports = await adapter.purgeExpiredTrash(parsed.asOf);
    return Object.freeze({
      outputSchemaVersion: 1,
      command: parsed.command,
      asOf: parsed.asOf,
      purgedCount: reports.length,
      reports,
    });
  }
  if (!parsed.objectType || !parsed.objectId) {
    throw new Error(ADMIN_CLI_ERROR_CODES.ARGUMENT_INVALID);
  }
  if (parsed.command === "delete.inspect") {
    return Object.freeze({
      outputSchemaVersion: 1,
      command: parsed.command,
      report: adapter.inspect(parsed.objectType, parsed.objectId) ?? null,
    });
  }
  const confirmationAction =
    parsed.command === "delete.trash"
      ? "TRASH"
      : parsed.command === "delete.restore"
        ? "RESTORE"
        : "DELETE";
  const confirmation = `${confirmationAction}_${parsed.objectType}_${parsed.objectId}`;
  const threadImpact =
    parsed.objectType === "thread"
      ? adapter.inspectThreadImpact(parsed.objectId)
      : { associatedTaskIds: [], activeTaskIds: [] };
  writeServiceDiagnostic(output, {
    component: "admin-cli",
    event: "mutation.plan",
    action: parsed.command,
    target: `${parsed.objectType}:${parsed.objectId}`,
    stoppedServiceRequired: true,
    associatedTaskIds: threadImpact.associatedTaskIds,
    activeTaskIds: threadImpact.activeTaskIds,
    confirmation,
  });
  if (parsed.confirmation !== confirmation) {
    throw new Error(ADMIN_CLI_ERROR_CODES.CONFIRMATION_REQUIRED);
  }
  const report =
    parsed.command === "delete.trash"
      ? await adapter.trashObject({
          objectType: parsed.objectType as "thread" | "task" | "memory",
          objectId: parsed.objectId,
        })
      : parsed.command === "delete.restore"
        ? await adapter.restoreObject({
            objectType: parsed.objectType as "thread" | "task" | "memory",
            objectId: parsed.objectId,
          })
        : await adapter.deleteImmediately({
            objectType: parsed.objectType,
            objectId: parsed.objectId,
          });
  return Object.freeze({ outputSchemaVersion: 1, command: parsed.command, ...report });
}

export async function runAdminCli(
  arguments_: readonly string[],
  output: NodeJS.WritableStream = process.stdout,
  errorOutput: NodeJS.WritableStream = process.stderr,
): Promise<number> {
  try {
    if (arguments_[0] === "workspace") {
      output.write(`${JSON.stringify(await runWorkspaceCommand(arguments_))}\n`);
      return 0;
    }
    if (arguments_[0] === "init") {
      output.write(`${JSON.stringify(await runInitializeCommand(arguments_))}\n`);
      return 0;
    }
    if (arguments_[0] === "diagnose") {
      output.write(`${JSON.stringify(await runDiagnoseCommand(arguments_))}\n`);
      return 0;
    }
    if (arguments_[0] === "sign-in") {
      output.write(`${JSON.stringify(await runSignInCommand(arguments_))}\n`);
      return 0;
    }
    if (arguments_[0] === "push") {
      output.write(`${JSON.stringify(await runPushCommand(arguments_))}\n`);
      return 0;
    }
    if (arguments_[0] === "thread") {
      output.write(`${JSON.stringify(await runThreadCommand(arguments_, output))}\n`);
      return 0;
    }
    if (arguments_[0] === "data") {
      output.write(`${JSON.stringify(await runDataCommand(arguments_, output))}\n`);
      return 0;
    }
    if (arguments_[0] === "memory") {
      output.write(`${JSON.stringify(await runMemoryCommand(arguments_, output))}\n`);
      return 0;
    }
    const parsed = parseArguments(arguments_);
    const result = parsed.command.startsWith("backup.")
      ? await backupCommand(parsed, output)
      : parsed.command.startsWith("delete.")
        ? await deletionCommand(parsed, output)
        : parsed.command === "doctor"
          ? await doctor(parsed.configurationPath)
          : parsed.command === "db.status"
            ? await databaseStatus(parsed.configurationPath)
            : parsed.command === "db.open-check"
              ? await openCheck(parsed.configurationPath)
              : parsed.command === "state.moved-away"
                ? await movedAway(parsed.configurationPath, parsed.confirmation, output)
                : await migrate(parsed.configurationPath, parsed.confirmation, output);
    output.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    errorOutput.write(`${JSON.stringify({ error: { code: stableErrorCode(error) } })}\n`);
    return 1;
  }
}
