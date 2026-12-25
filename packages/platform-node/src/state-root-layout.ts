// biome-ignore-all lint/complexity/useLiteralKeys: untrusted authority JSON stays index-signature typed until validated
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type {
  AgentId,
  AuthorityLeaseId,
  DeploymentAuthorityState,
  DeploymentId,
  OwnerId,
} from "@himawari-agent/domain";
import {
  activateDeployment,
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createTransferId,
  retireDeployment,
} from "@himawari-agent/domain";

export const STATE_ROOT_ERROR_CODES = Object.freeze({
  PATH_UNSAFE: "STATE_ROOT_PATH_UNSAFE",
  PERMISSIONS_UNSAFE: "STATE_ROOT_PERMISSIONS_UNSAFE",
  AUTHORITY_INVALID: "STATE_ROOT_AUTHORITY_INVALID",
  AUTHORITY_WRITE_FAILED: "STATE_ROOT_AUTHORITY_WRITE_FAILED",
  BOOT_BINDING_INVALID: "STATE_ROOT_BOOT_BINDING_INVALID",
  BOOT_BINDING_WRITE_FAILED: "STATE_ROOT_BOOT_BINDING_WRITE_FAILED",
  MIGRATION_REHEARSAL_INVALID: "STATE_ROOT_MIGRATION_REHEARSAL_INVALID",
} as const);

export type StateRootErrorCode =
  (typeof STATE_ROOT_ERROR_CODES)[keyof typeof STATE_ROOT_ERROR_CODES];

export class StateRootLifecycleError extends Error {
  readonly code: StateRootErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: StateRootErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = "StateRootLifecycleError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export interface StateRootLayout {
  readonly root: string;
  readonly data: string;
  readonly runtime: string;
  readonly cache: string;
  readonly payloadCiphertext: string;
  readonly authorityFile: string;
  readonly agentServiceBootBindingFile: string;
}

export interface AgentServiceBootBinding {
  readonly schemaVersion: 2;
  readonly agentServiceInstanceId: string;
  readonly agentServiceBootId: string;
  readonly workerInstanceId: string;
  readonly workerBootId: string;
  readonly authorityLeaseId: AuthorityLeaseId;
  readonly deploymentId: DeploymentId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
}

export interface WorkerServiceBootBinding {
  readonly schemaVersion: 1;
  readonly workerInstanceId: string;
  readonly workerBootId: string;
  readonly deploymentId: DeploymentId;
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
}

const AUTHORITY_FIELDS = Object.freeze([
  "schemaVersion",
  "id",
  "ownerId",
  "agentId",
  "revision",
  "status",
  "authorityEpoch",
  "fencingToken",
  "transferId",
]);

async function ensureRestrictedDirectory(directory: string, resource: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await stat(directory);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.PERMISSIONS_UNSAFE,
      "State-root directory permissions are unsafe",
      { resource },
    );
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.PERMISSIONS_UNSAFE,
      "State-root directory is not owned by the service account",
      { resource },
    );
  }
}

const RELEASE_RUNTIME_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function agentServiceStandbyMarker(layout: Pick<StateRootLayout, "runtime">): string {
  return path.join(layout.runtime, "agent-service.standby");
}

export function agentServiceHandoverStopMarker(layout: Pick<StateRootLayout, "runtime">): string {
  return path.join(layout.runtime, "agent-service.handover-stop");
}

export function agentServiceStopPlan(layout: Pick<StateRootLayout, "runtime">): string {
  return path.join(layout.runtime, "agent-service.stop-plan.json");
}

export function agentServiceMigrationRehearsal(layout: Pick<StateRootLayout, "runtime">): string {
  return path.join(layout.runtime, "agent-service.migration-rehearsal.json");
}

export async function readMigrationRehearsal(
  layout: Pick<StateRootLayout, "runtime">,
): Promise<
  { readonly migrationIds: readonly string[]; readonly schemaFingerprint: string } | undefined
> {
  const file = agentServiceMigrationRehearsal(layout);
  const invalid = () =>
    new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.MIGRATION_REHEARSAL_INVALID,
      "The record of the rehearsed migrations is unsafe or unreadable",
    );
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return undefined;
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw invalid();
  let value: { readonly migrationIds?: unknown; readonly schemaFingerprint?: unknown } | null;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw invalid();
  }
  const { migrationIds, schemaFingerprint } = value ?? {};
  if (
    !Array.isArray(migrationIds) ||
    !migrationIds.every((id) => typeof id === "string") ||
    typeof schemaFingerprint !== "string"
  )
    throw invalid();
  return Object.freeze({ migrationIds: Object.freeze([...migrationIds]), schemaFingerprint });
}

export function isRuntimePartition(stateRoot: string, runtimeDirectory: string): boolean {
  const partition = path.join(stateRoot, "runtime");
  if (runtimeDirectory === partition) return true;
  return (
    path.dirname(runtimeDirectory) === partition &&
    RELEASE_RUNTIME_NAME.test(path.basename(runtimeDirectory))
  );
}

export async function initializeStateRoot(
  stateRoot: string,
  runtimeDirectory: string = path.join(stateRoot, "runtime"),
): Promise<StateRootLayout> {
  if (!path.isAbsolute(stateRoot) || path.normalize(stateRoot) !== stateRoot) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.PATH_UNSAFE,
      "State root must be a normalized absolute path",
    );
  }
  if (!isRuntimePartition(stateRoot, runtimeDirectory)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.PATH_UNSAFE,
      "Runtime directory must be the state-root runtime partition or one release directory inside it",
    );
  }
  const layout = Object.freeze({
    root: stateRoot,
    data: path.join(stateRoot, "data"),
    runtime: runtimeDirectory,
    cache: path.join(stateRoot, "cache"),
    payloadCiphertext: path.join(stateRoot, "data", "payload-ciphertext"),
    authorityFile: path.join(stateRoot, "authority.json"),
    agentServiceBootBindingFile: path.join(runtimeDirectory, "agent-service.boot.json"),
  });
  await ensureRestrictedDirectory(layout.root, "state-root");
  await ensureRestrictedDirectory(layout.data, "data-partition");
  await ensureRestrictedDirectory(path.join(stateRoot, "runtime"), "runtime-partition");
  await ensureRestrictedDirectory(layout.runtime, "runtime-partition");
  await ensureRestrictedDirectory(layout.cache, "cache-partition");
  await ensureRestrictedDirectory(layout.payloadCiphertext, "payload-ciphertext");
  return layout;
}

function authorityJson(authority: DeploymentAuthorityState): string {
  return `${JSON.stringify({
    schemaVersion: 1,
    id: authority.id,
    ownerId: authority.ownerId,
    agentId: authority.agentId,
    revision: authority.revision,
    status: authority.status,
    authorityEpoch: authority.authorityEpoch,
    fencingToken: authority.fencingToken,
    transferId: authority.transferId,
  })}\n`;
}

function parseNonNegativeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Authority record is invalid",
      { field },
    );
  }
  return value as number;
}

function parsePositiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is invalid",
      { field },
    );
  }
  return value as number;
}

function bootBindingPath(layout: StateRootLayout): string {
  return layout.agentServiceBootBindingFile;
}

const BOOT_BINDING_FIELDS = Object.freeze([
  "schemaVersion",
  "agentServiceInstanceId",
  "agentServiceBootId",
  "workerInstanceId",
  "workerBootId",
  "authorityLeaseId",
  "deploymentId",
  "ownerId",
  "agentId",
  "authorityEpoch",
  "fencingToken",
]);

function bootBindingJson(binding: AgentServiceBootBinding): string {
  return `${JSON.stringify(binding)}\n`;
}

function assertBootBindingText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is invalid",
      { field },
    );
  }
  return value;
}

export async function writeAgentServiceBootBinding(
  layout: StateRootLayout,
  input: {
    readonly agentServiceInstanceId: string;
    readonly agentServiceBootId: string;
    readonly workerInstanceId: string;
    readonly workerBootId: string;
    readonly authorityLeaseId: string;
    readonly authority: DeploymentAuthorityState;
  },
): Promise<AgentServiceBootBinding> {
  if (input.authority.status !== "active") {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Only active authority may publish an Agent Service boot binding",
    );
  }
  const binding = Object.freeze({
    schemaVersion: 2 as const,
    agentServiceInstanceId: assertBootBindingText(
      input.agentServiceInstanceId,
      "agentServiceInstanceId",
    ),
    agentServiceBootId: assertBootBindingText(input.agentServiceBootId, "agentServiceBootId"),
    workerInstanceId: assertBootBindingText(input.workerInstanceId, "workerInstanceId"),
    workerBootId: assertBootBindingText(input.workerBootId, "workerBootId"),
    authorityLeaseId: createAuthorityLeaseId(
      assertBootBindingText(input.authorityLeaseId, "authorityLeaseId"),
    ),
    deploymentId: input.authority.id,
    ownerId: input.authority.ownerId,
    agentId: input.authority.agentId,
    authorityEpoch: parsePositiveInteger(input.authority.authorityEpoch, "authorityEpoch"),
    fencingToken: parsePositiveInteger(input.authority.fencingToken, "fencingToken"),
  });
  const temporary = path.join(
    layout.runtime,
    `.agent-service.boot-${process.pid}-${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(bootBindingJson(binding));
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, bootBindingPath(layout));
    await chmod(bootBindingPath(layout), 0o600);
    const directory = await open(layout.runtime, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_WRITE_FAILED,
      "Agent Service boot binding could not be atomically committed",
    );
  }
  return binding;
}

export async function readAgentServiceBootBinding(
  layout: StateRootLayout,
): Promise<AgentServiceBootBinding> {
  const file = bootBindingPath(layout);
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is missing or unsafe",
    );
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is not owned by the service account",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is not valid JSON",
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding is invalid",
    );
  }
  const input = value as Record<string, unknown>;
  if (
    input["schemaVersion"] !== 2 ||
    Object.keys(input).some((field) => !BOOT_BINDING_FIELDS.includes(field))
  ) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Agent Service boot binding fields are invalid",
    );
  }
  const binding = Object.freeze({
    schemaVersion: 2 as const,
    agentServiceInstanceId: assertBootBindingText(
      input["agentServiceInstanceId"],
      "agentServiceInstanceId",
    ),
    agentServiceBootId: assertBootBindingText(input["agentServiceBootId"], "agentServiceBootId"),
    workerInstanceId: assertBootBindingText(input["workerInstanceId"], "workerInstanceId"),
    workerBootId: assertBootBindingText(input["workerBootId"], "workerBootId"),
    authorityLeaseId: createAuthorityLeaseId(
      assertBootBindingText(input["authorityLeaseId"], "authorityLeaseId"),
    ),
    deploymentId: createDeploymentId(assertBootBindingText(input["deploymentId"], "deploymentId")),
    ownerId: createOwnerId(assertBootBindingText(input["ownerId"], "ownerId")),
    agentId: createAgentId(assertBootBindingText(input["agentId"], "agentId")),
    authorityEpoch: parsePositiveInteger(input["authorityEpoch"], "authorityEpoch"),
    fencingToken: parsePositiveInteger(input["fencingToken"], "fencingToken"),
  });
  return binding;
}

function workerServiceBootBindingPath(layout: StateRootLayout): string {
  return path.join(layout.runtime, "execution-worker.boot.json");
}

const WORKER_BOOT_BINDING_FIELDS = Object.freeze([
  "schemaVersion",
  "workerInstanceId",
  "workerBootId",
  "deploymentId",
  "ownerId",
  "agentId",
  "authorityEpoch",
  "fencingToken",
]);

async function commitWorkerRuntimeRecord(
  layout: StateRootLayout,
  file: string,
  record: object,
  label: string,
): Promise<void> {
  const temporary = path.join(
    layout.runtime,
    `.${path.basename(file, ".json")}-${process.pid}-${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(record)}\n`);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, file);
    await chmod(file, 0o600);
    const directory = await open(layout.runtime, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_WRITE_FAILED,
      `${label} could not be atomically committed`,
    );
  }
}

const WORKER_RUNTIME_RECORD_MAX_BYTES = 16_384;

async function readWorkerRuntimeRecord(
  file: string,
  fields: readonly string[],
  label: string,
): Promise<Record<string, unknown>> {
  const info = await lstat(file).catch(() => undefined);
  if (
    !info?.isFile() ||
    info.isSymbolicLink() ||
    (info.mode & 0o077) !== 0 ||
    info.size > WORKER_RUNTIME_RECORD_MAX_BYTES
  ) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${label} is missing or unsafe`,
    );
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${label} is not owned by the service account`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${label} is not valid JSON`,
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${label} is invalid`,
    );
  }
  const input = value as Record<string, unknown>;
  if (input["schemaVersion"] !== 1 || Object.keys(input).some((field) => !fields.includes(field))) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${label} fields are invalid`,
    );
  }
  return input;
}

const WORKER_BOOT_BINDING_LABEL = "Worker Service boot binding";

export async function writeWorkerServiceBootBinding(
  layout: StateRootLayout,
  input: {
    readonly workerInstanceId: string;
    readonly workerBootId: string;
    readonly authority: DeploymentAuthorityState;
  },
): Promise<WorkerServiceBootBinding> {
  if (input.authority.status !== "active") {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      "Only active authority may publish a Worker Service boot binding",
    );
  }
  const binding = Object.freeze({
    schemaVersion: 1 as const,
    workerInstanceId: assertBootBindingText(input.workerInstanceId, "workerInstanceId"),
    workerBootId: assertBootBindingText(input.workerBootId, "workerBootId"),
    deploymentId: input.authority.id,
    ownerId: input.authority.ownerId,
    agentId: input.authority.agentId,
    authorityEpoch: parsePositiveInteger(input.authority.authorityEpoch, "authorityEpoch"),
    fencingToken: parsePositiveInteger(input.authority.fencingToken, "fencingToken"),
  });
  await commitWorkerRuntimeRecord(
    layout,
    workerServiceBootBindingPath(layout),
    binding,
    WORKER_BOOT_BINDING_LABEL,
  );
  return binding;
}

export async function readWorkerServiceBootBinding(
  layout: StateRootLayout,
): Promise<WorkerServiceBootBinding> {
  const input = await readWorkerRuntimeRecord(
    workerServiceBootBindingPath(layout),
    WORKER_BOOT_BINDING_FIELDS,
    WORKER_BOOT_BINDING_LABEL,
  );
  return Object.freeze({
    schemaVersion: 1 as const,
    workerInstanceId: assertBootBindingText(input["workerInstanceId"], "workerInstanceId"),
    workerBootId: assertBootBindingText(input["workerBootId"], "workerBootId"),
    deploymentId: createDeploymentId(assertBootBindingText(input["deploymentId"], "deploymentId")),
    ownerId: createOwnerId(assertBootBindingText(input["ownerId"], "ownerId")),
    agentId: createAgentId(assertBootBindingText(input["agentId"], "agentId")),
    authorityEpoch: parsePositiveInteger(input["authorityEpoch"], "authorityEpoch"),
    fencingToken: parsePositiveInteger(input["fencingToken"], "fencingToken"),
  });
}

export interface WorkerQualifiedDeploymentRecord {
  readonly schemaVersion: 1;
  readonly workerInstanceId: string;
  readonly workerBootId: string;
  readonly deploymentId: DeploymentId;
  readonly snapshotDigest: string;
}

const WORKER_QUALIFIED_DEPLOYMENT_FIELDS = Object.freeze([
  "schemaVersion",
  "workerInstanceId",
  "workerBootId",
  "deploymentId",
  "snapshotDigest",
]);
const WORKER_QUALIFIED_DEPLOYMENT_LABEL = "Worker qualified deployment record";
const SNAPSHOT_DIGEST = /^sha256:[0-9a-f]{64}$/u;

function workerQualifiedDeploymentPath(layout: StateRootLayout): string {
  return path.join(layout.runtime, "execution-worker.qualified.json");
}

function assertSnapshotDigest(value: unknown): string {
  const digest = assertBootBindingText(value, "snapshotDigest");
  if (!SNAPSHOT_DIGEST.test(digest)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.BOOT_BINDING_INVALID,
      `${WORKER_QUALIFIED_DEPLOYMENT_LABEL} is invalid`,
      { field: "snapshotDigest" },
    );
  }
  return digest;
}

export async function clearWorkerQualifiedDeployment(layout: StateRootLayout): Promise<void> {
  await rm(workerQualifiedDeploymentPath(layout), { force: true });
}

export async function writeWorkerQualifiedDeployment(
  layout: StateRootLayout,
  input: {
    readonly workerInstanceId: string;
    readonly workerBootId: string;
    readonly deploymentId: DeploymentId;
    readonly snapshotDigest: string;
  },
): Promise<WorkerQualifiedDeploymentRecord> {
  const record = Object.freeze({
    schemaVersion: 1 as const,
    workerInstanceId: assertBootBindingText(input.workerInstanceId, "workerInstanceId"),
    workerBootId: assertBootBindingText(input.workerBootId, "workerBootId"),
    deploymentId: input.deploymentId,
    snapshotDigest: assertSnapshotDigest(input.snapshotDigest),
  });
  await commitWorkerRuntimeRecord(
    layout,
    workerQualifiedDeploymentPath(layout),
    record,
    WORKER_QUALIFIED_DEPLOYMENT_LABEL,
  );
  return record;
}

export async function readWorkerQualifiedDeployment(
  layout: StateRootLayout,
): Promise<WorkerQualifiedDeploymentRecord> {
  const input = await readWorkerRuntimeRecord(
    workerQualifiedDeploymentPath(layout),
    WORKER_QUALIFIED_DEPLOYMENT_FIELDS,
    WORKER_QUALIFIED_DEPLOYMENT_LABEL,
  );
  return Object.freeze({
    schemaVersion: 1 as const,
    workerInstanceId: assertBootBindingText(input["workerInstanceId"], "workerInstanceId"),
    workerBootId: assertBootBindingText(input["workerBootId"], "workerBootId"),
    deploymentId: createDeploymentId(assertBootBindingText(input["deploymentId"], "deploymentId")),
    snapshotDigest: assertSnapshotDigest(input["snapshotDigest"]),
  });
}

export async function writeAuthorityFile(
  layout: StateRootLayout,
  authority: DeploymentAuthorityState,
): Promise<void> {
  const temporary = path.join(layout.root, `.authority-${process.pid}-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(authorityJson(authority));
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, layout.authorityFile);
    await chmod(layout.authorityFile, 0o600);
    const directory = await open(layout.root, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_WRITE_FAILED,
      "Authority record could not be atomically committed",
    );
  }
}

export async function readAuthorityFile(
  layout: StateRootLayout,
): Promise<DeploymentAuthorityState> {
  const info = await lstat(layout.authorityFile).catch(() => undefined);
  if (!info?.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Authority record is missing or unsafe",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(layout.authorityFile, "utf8"));
  } catch {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Authority record is not valid JSON",
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Authority record is invalid",
    );
  }
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).filter((field) => !AUTHORITY_FIELDS.includes(field));
  const status = input["status"];
  if (
    input["schemaVersion"] !== 1 ||
    unknown.length > 0 ||
    typeof input["id"] !== "string" ||
    typeof input["ownerId"] !== "string" ||
    typeof input["agentId"] !== "string" ||
    !(["inactive_ready", "active", "retired_pending_transfer", "retired"] as const).includes(
      status as never,
    ) ||
    (input["transferId"] !== null && typeof input["transferId"] !== "string")
  ) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Authority record fields are invalid",
    );
  }
  const authorityEpoch = parseNonNegativeInteger(input["authorityEpoch"], "authorityEpoch");
  const fencingToken = parseNonNegativeInteger(input["fencingToken"], "fencingToken");
  if (status === "active" && (authorityEpoch === 0 || fencingToken === 0)) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Active authority requires a positive epoch and fence",
    );
  }
  return Object.freeze({
    id: createDeploymentId(input["id"]),
    ownerId: createOwnerId(input["ownerId"]),
    agentId: createAgentId(input["agentId"]),
    revision: parseNonNegativeInteger(input["revision"], "revision"),
    status: status as DeploymentAuthorityState["status"],
    authorityEpoch,
    fencingToken,
    transferId:
      input["transferId"] === null ? null : createTransferId(input["transferId"] as string),
  });
}

export async function markAuthorityTransferPending(
  layout: StateRootLayout,
  input: { readonly deploymentId: string; readonly transferId: string },
): Promise<DeploymentAuthorityState> {
  const current = await readAuthorityFile(layout);
  if (
    current.id === input.deploymentId &&
    current.status === "retired_pending_transfer" &&
    current.transferId === input.transferId
  ) {
    return current;
  }
  if (current.id !== input.deploymentId || current.status !== "active") {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Only the current active deployment may enter transfer-pending state",
    );
  }
  const next = retireDeployment(
    Object.freeze({ ...current, transferId: createTransferId(input.transferId) }),
    "retired_pending_transfer",
  );
  await writeAuthorityFile(layout, next);
  return next;
}

export async function establishImportedAuthority(
  layout: StateRootLayout,
  input: {
    readonly deploymentId: string;
    readonly ownerId: string;
    readonly agentId: string;
    readonly sourceAuthorityEpoch: number;
    readonly transferId: string;
  },
): Promise<DeploymentAuthorityState> {
  if (!Number.isSafeInteger(input.sourceAuthorityEpoch) || input.sourceAuthorityEpoch < 1) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Imported authority requires a positive source authority epoch",
    );
  }
  if (await lstat(layout.authorityFile).catch(() => undefined)) {
    const current = await readAuthorityFile(layout);
    if (
      current.id === input.deploymentId &&
      current.ownerId === input.ownerId &&
      current.agentId === input.agentId &&
      current.status === "inactive_ready" &&
      current.authorityEpoch === 0 &&
      current.fencingToken === 0 &&
      current.transferId === input.transferId
    ) {
      return current;
    }
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Imported authority requires an empty target authority slot",
    );
  }
  const authority = Object.freeze({
    id: createDeploymentId(input.deploymentId),
    ownerId: createOwnerId(input.ownerId),
    agentId: createAgentId(input.agentId),
    revision: 0,
    status: "inactive_ready" as const,
    authorityEpoch: 0,
    fencingToken: 0,
    transferId: createTransferId(input.transferId),
  });
  await writeAuthorityFile(layout, authority);
  return authority;
}

export async function activateImportedAuthority(
  layout: StateRootLayout,
  input: {
    readonly deploymentId: string;
    readonly transferId: string;
    readonly authorityEpoch: number;
    readonly fencingToken: number;
  },
): Promise<DeploymentAuthorityState> {
  const current = await readAuthorityFile(layout);
  if (
    current.id === input.deploymentId &&
    current.status === "active" &&
    current.transferId === input.transferId &&
    current.authorityEpoch === input.authorityEpoch &&
    current.fencingToken === input.fencingToken
  ) {
    return current;
  }
  if (
    current.id !== input.deploymentId ||
    current.status !== "inactive_ready" ||
    current.transferId !== input.transferId
  ) {
    throw new StateRootLifecycleError(
      STATE_ROOT_ERROR_CODES.AUTHORITY_INVALID,
      "Imported authority is not ready for this transfer activation",
    );
  }
  const active = activateDeployment(current, {
    authorityEpoch: input.authorityEpoch,
    fencingToken: input.fencingToken,
  });
  await writeAuthorityFile(layout, active);
  return active;
}
