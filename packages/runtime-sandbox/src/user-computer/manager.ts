import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { REJECTED_PATH_COMPONENT_PREFIX } from "@himawari-agent/execution-contracts";
import type { ProjectComputersConfig, UserComputerConfig } from "./config.ts";
import {
  type ComputerDisk,
  computerDiskPaths,
  prepareComputerDisk,
  removeComputerDisk,
} from "./disk.ts";
import {
  allocatedBytes,
  type DiskSample,
  decideDiskRoom,
  fillingTheDisk,
  hostFreeDiskBytes,
  returnFreedSpace,
} from "./disk-room.ts";
import { type DockerCommand, dockerCli } from "./docker-command.ts";
import { connectToProgram, join } from "./door.ts";
import {
  applyPendingChange,
  type DraftPaths,
  draftExists,
  draftKey,
  draftNews,
  draftPaths,
  draftStoreRoot,
  dropPendingChange,
  hasPendingChanges,
  inspectDraft,
  mountDraft,
  prepareDraftStore,
  readDraftFile,
  readPendingFile,
  refreshDraft,
  releaseDraftStore,
  removeDraft,
  retireDraft,
  settleDraft,
} from "./drafts.ts";
import {
  ANY_PUBLIC_SITE,
  type ComputerEgress,
  newEgressToken,
  normalizeAllowedDomains,
  openComputerEgress,
} from "./egress.ts";
import {
  type EgressAuthority,
  INSTALL_TRUST_SCRIPT,
  openEgressAuthority,
  TRUST_ENVIRONMENT,
  TRUST_MOUNT,
} from "./egress-authority.ts";
import { type EgressReviewChannel, EgressReviewDesk } from "./egress-review.ts";
import { type EgressTraffic, EgressTrafficLog } from "./egress-traffic.ts";
import type { ComputerFirewall } from "./firewall.ts";
import {
  attachKeptCommand,
  EXEC_ID_VARIABLE,
  keptCommandId,
  keptCommandIds,
  keptOutputLimit,
  listKeptCommands,
  readKeptCommand,
  startKeptCommand,
  watchKeptCommand,
} from "./kept-commands.ts";
import { type LineMemoryUse, ProjectMemory, readLineMemory } from "./line-memory.ts";
import {
  computerMemoryBytes,
  computersThatFit,
  decideAdmission,
  hostAvailableMemoryBytes,
} from "./memory.ts";
import {
  copyDisk,
  copyFrozenDisk,
  DISK_COPY_MS,
  dropUnusedProjectSystems,
  mountProjectSystem,
  type ProjectMount,
  prepareProjectSystem,
  projectHome,
  thawProjectDisk,
  unmountProjectSystem,
} from "./project-disk.ts";
import { isProjectLine, type ProjectLine, projectKey, projectLineKey } from "./project-line.ts";
import { type ProjectSubnet, projectSubnets } from "./project-network.ts";
import { projectRelay } from "./project-relay.ts";
import {
  BROWSER_DATA_DIRECTORY,
  BROWSER_PROFILE_DIRECTORY,
  BROWSER_PROGRAM,
  COMPUTER_HOME,
  COMPUTER_RUNTIME,
  computerCommandUnknown,
  isTrialDraft,
  type ProjectLineLimit,
  USER_COMPUTER_KINDS,
  type UserComputerAttachInput,
  type UserComputerCommandRef,
  type UserComputerCommands,
  type UserComputerDoorInput,
  type UserComputerDoors,
  type UserComputerDraftApplyResult,
  type UserComputerDraftFile,
  type UserComputerDraftInput,
  type UserComputerDraftNews,
  type UserComputerDraftNewsInput,
  type UserComputerDraftPathInput,
  type UserComputerDraftReport,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerExecInput,
  type UserComputerExecResult,
  type UserComputerKind,
  type UserComputerLiveInput,
  type UserComputerLiveStream,
  type UserComputerLiveViews,
  type UserComputerProjects,
  type UserComputerRoom,
  type UserComputerRoomInput,
  type UserComputerRoomResult,
  type UserComputerSeedInput,
  type UserComputerSeedResult,
  type UserComputerStatus,
  type UserComputerStopInput,
  type UserComputers,
  type UserComputerTrialDraftChanges,
  type UserComputerTrialDraftInput,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "./types.ts";

const LABEL = "io.himawari.computer";
const POLICY_LABEL = `${LABEL}.policy`;
const RUNTIME_LABEL = `${LABEL}.runtime`;
const WORKSPACE_DIRECTORY = "workspace";
const STOP_EXEC_SCRIPT = `for signal in STOP KILL KILL KILL; do for process in /proc/[0-9]*; do case "$(tr '\\0' '\\n' < "$process/environ" 2>/dev/null)" in *"${EXEC_ID_VARIABLE}=$0"*) kill "-$signal" "\${process#/proc/}" 2>/dev/null;; esac; done; done`;
const RESERVED_VARIABLES = new Set([
  EXEC_ID_VARIABLE,
  "HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NODE_USE_ENV_PROXY",
  ...Object.keys(TRUST_ENVIRONMENT),
]);
const CAPABILITIES = ["CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "SETUID", "SETGID", "KILL"];
const CPU_SHARES_BELOW_SERVICES = 512;
const KILL_AFTER_SECONDS = 2;
const CLIENT_GRACE_MS = 10_000;
const KILLED_EXIT_CODE = 137;
const BROWSER_STOP_SECONDS = 30;
const LIVE_LINE_LIMIT = 64 * 1024;
const DRAFT_KEY_MARK = "-draft-";
const WATCH_LIMIT_MS = 86_400_000;
const LOCAL_ADDRESSES = "localhost,127.0.0.1,::1";
const DIRECT_ENVIRONMENT = Object.freeze({
  NO_PROXY: LOCAL_ADDRESSES,
  no_proxy: LOCAL_ADDRESSES,
});
const LINE_ENVIRONMENT = Object.freeze({ ...TRUST_ENVIRONMENT, NODE_USE_ENV_PROXY: "1" });

async function dropHostReservedEntries(workspace: string): Promise<void> {
  for (const name of await readdir(workspace))
    if (name.startsWith(REJECTED_PATH_COMPONENT_PREFIX))
      await rm(path.join(workspace, name), { recursive: true, force: true });
}

export function computerOwnerKey(ownerId: string): string {
  return createHash("sha256").update(`himawari-computer:${ownerId}`).digest("hex").slice(0, 24);
}

export function computerKey(ownerId: string, kind: UserComputerKind = "main"): string {
  const ownerKey = computerOwnerKey(ownerId);
  return kind === "main" ? ownerKey : `${ownerKey}-${kind}`;
}

const isLineKey = (key: string) => key.includes("-project-");
const isBrowserKey = (key: string) => key.endsWith("-browser");

const mebibytes = (bytes: number) => Math.max(0, Math.floor(bytes / (1024 * 1024)));

async function present(file: string) {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

export function computerDraftKey(ownerId: string, draft: string): string {
  return `${computerOwnerKey(ownerId)}${DRAFT_KEY_MARK}${draftKey(draft)}`;
}

interface ComputerTarget {
  readonly key: string;
  readonly networkKey: string;
  readonly home: string | null;
  readonly line: ProjectLine | null;
}

interface ComputerProfile {
  readonly image: UserComputerConfig["image"];
  readonly policy: string;
  readonly limits: readonly string[];
  readonly mounts: readonly ProjectMount[];
  readonly command: readonly string[];
  readonly startBytes: number;
}

interface PreparedLine {
  readonly home: string;
  readonly profile: ComputerProfile;
}

export function computerNames(ownerKey: string) {
  return {
    container: `himawari-computer-${ownerKey}`,
    network: `himawari-computer-net-${ownerKey}`,
  };
}

interface Entry {
  activeCalls: number;
  lastActivityMs: number;
  egress: ComputerEgress | null;
  egressHost: string | null;
  lock: Promise<unknown>;
  browserDataMoved: boolean;
  traffic: EgressTrafficLog | null;
  lineContainer: string | null;
  lineUse: LineMemoryUse;
}

const NOTHING_USED: LineMemoryUse = { usedBytes: 0, ranOut: false };

interface ComputerState {
  readonly ownerKey: string;
  readonly lastStartedAt: string | null;
  readonly lastActivityAt: string | null;
  readonly seededFrom?: string | null;
  readonly seededAt?: string | null;
  readonly project?: ProjectState;
}

interface ProjectState {
  readonly line: ProjectLine;
  readonly image: UserComputerConfig["image"];
  readonly egressToken: string;
  readonly sites?: readonly string[];
  readonly memoryBytes?: number;
}

interface ProjectBase {
  readonly image: UserComputerConfig["image"];
  readonly keptAt: string;
}

function limitedSites(sites: unknown): readonly string[] {
  if (!Array.isArray(sites) || !sites.every((site) => typeof site === "string"))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "sites");
  try {
    const wanted = normalizeAllowedDomains(sites);
    if (!wanted.includes(ANY_PUBLIC_SITE)) return wanted;
  } catch {
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "sites");
  }
  throw new UserComputerError("COMPUTER_REQUEST_INVALID", "sites");
}

async function resolveUnder(roots: readonly string[], candidate: string): Promise<string | null> {
  if (!path.isAbsolute(candidate) || candidate.includes("\0")) return null;
  const resolved = await realpath(candidate).catch(() => null);
  if (!resolved) return null;
  const info = await stat(resolved).catch(() => null);
  if (!info?.isDirectory()) return null;
  for (const root of roots) {
    const base = await realpath(root).catch(() => null);
    if (base && (resolved === base || resolved.startsWith(`${base}/`))) return resolved;
  }
  return null;
}

interface Inspected {
  readonly Id: string;
  readonly State: { readonly Running: boolean; readonly OOMKilled?: boolean };
  readonly Config: { readonly Labels: Record<string, string> | null };
  readonly NetworkSettings?: {
    readonly Networks?: Record<string, { readonly IPAddress?: string }>;
  };
}

export interface UserComputerManagerOptions {
  readonly now?: () => number;
  readonly availableMemoryBytes?: () => Promise<number>;
  readonly freeDiskBytes?: () => Promise<number>;
  readonly firewall?: ComputerFirewall;
}

function assertNames(
  input: UserComputerStopInput,
  names: readonly (keyof UserComputerCommandRef)[],
): void {
  for (const name of names) {
    const value = input[name];
    if (typeof value !== "string" || value === "" || value.includes("\0"))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", name);
  }
}

function commandId(input: UserComputerCommandRef): string {
  assertNames(input, ["ownerId", "draft", "keep"]);
  return keptCommandId(input.ownerId, input.draft, input.keep);
}

function assertOutputLimit(maxOutputBytes: number): void {
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0)
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "maxOutputBytes");
}

function deadlineOf(value: string): number {
  const deadlineMs = Date.parse(value);
  if (!Number.isFinite(deadlineMs))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "deadlineAt");
  return deadlineMs;
}

export function execRequest(
  input: UserComputerExecInput,
  { now, projects }: { readonly now: number; readonly projects: boolean },
) {
  if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
  if (
    !Array.isArray(input.argv) ||
    input.argv.length === 0 ||
    input.argv.some((part) => typeof part !== "string" || part.includes("\0"))
  )
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "argv");
  assertOutputLimit(input.maxOutputBytes);
  if (input.cwd !== undefined && (!input.cwd.startsWith("/") || input.cwd.includes("\0")))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "cwd");
  if (input.computer !== undefined && !USER_COMPUTER_KINDS.includes(input.computer))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "computer");
  if (
    input.draft !== undefined &&
    (typeof input.draft !== "string" ||
      input.draft === "" ||
      input.draft.includes("\0") ||
      input.computer === "browser")
  )
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "draft");
  if (input.keep !== undefined && (input.draft === undefined || input.stdin !== undefined))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "keep");
  const keptId =
    input.keep === undefined || input.draft === undefined
      ? null
      : commandId({ ownerId: input.ownerId, draft: input.draft, keep: input.keep });
  if (input.draftHeard !== undefined && (input.draft === undefined || !listsNews(input.draftHeard)))
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "draftHeard");
  if (
    input.computer === "browser" &&
    (input.argv.length !== 1 ||
      input.argv[0] !== BROWSER_PROGRAM ||
      input.cwd !== undefined ||
      input.env !== undefined ||
      input.runtime !== undefined)
  )
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "browser");
  for (const [name, value] of Object.entries(input.env ?? {}))
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
      RESERVED_VARIABLES.has(name) ||
      value.includes("\0")
    )
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", `env.${name}`);
  const deadlineMs = deadlineOf(input.deadlineAt);
  if (deadlineMs - now < 1000) throw new UserComputerError("COMPUTER_DEADLINE_PASSED");
  let targets: readonly string[];
  try {
    targets = normalizeAllowedDomains(input.allowedDomains);
  } catch (error) {
    throw new UserComputerError(
      "COMPUTER_REQUEST_INVALID",
      error instanceof Error ? error.message : "allowedDomains",
    );
  }
  if (input.project !== undefined) {
    if (!projects)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "这台机器没有配置项目电脑");
    if (
      !isProjectLine({ ownerId: input.ownerId, ...input.project }) ||
      input.computer !== undefined ||
      input.draft !== undefined ||
      input.runtime !== undefined
    )
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "project");
    if (targets.length !== 1 || targets[0] !== ANY_PUBLIC_SITE)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "allowedDomains");
  } else if (targets.includes(ANY_PUBLIC_SITE) && input.computer !== "browser")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "allowedDomains");
  return { deadlineMs, targets, keptId };
}

export function liveRequest(input: UserComputerLiveInput): Omit<UserComputerLiveInput, "ownerId"> {
  if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
  if (typeof input.session !== "string")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "session");
  if (input.open !== undefined && typeof input.open?.url !== "string")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "open");
  for (const name of [
    "maxWidth",
    "maxHeight",
    "quality",
    "controlLimitMs",
    "controlWarnMs",
    "maxFileBytes",
  ] as const)
    if (!Number.isSafeInteger(input[name]))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", name);
  return {
    session: input.session,
    ...(input.open === undefined ? {} : { open: input.open }),
    maxWidth: input.maxWidth,
    maxHeight: input.maxHeight,
    quality: input.quality,
    controlLimitMs: input.controlLimitMs,
    controlWarnMs: input.controlWarnMs,
    maxFileBytes: input.maxFileBytes,
  };
}

function listsNews(heard: unknown): heard is readonly string[] {
  return Array.isArray(heard) && heard.every((id) => typeof id === "string" && id !== "");
}

function reportsPaths(report: UserComputerDraftNewsInput["report"] | null | undefined): boolean {
  return (
    !!report &&
    typeof report.scope === "string" &&
    !report.scope.startsWith("/") &&
    !report.scope.split("/").some((part) => part === "..") &&
    Array.isArray(report.skipNames) &&
    report.skipNames.every((name) => typeof name === "string") &&
    Number.isSafeInteger(report.limit) &&
    report.limit >= 0
  );
}

export class UserComputerManager
  implements
    UserComputers,
    UserComputerWorkspaces,
    UserComputerLiveViews,
    UserComputerDrafts,
    UserComputerTrialDrafts,
    UserComputerCommands,
    UserComputerProjects,
    UserComputerDoors,
    UserComputerRoom
{
  private readonly config: UserComputerConfig;
  private readonly docker: DockerCommand;
  private readonly now: () => number;
  private readonly firewall: ComputerFirewall | null;
  private readonly availableMemoryBytes: () => Promise<number>;
  private readonly freeDiskBytes: () => Promise<number>;
  private lineDisks: DiskSample = { atMs: 0, bytes: new Map() };
  private readonly entries = new Map<string, Entry>();
  private readonly followers = new Map<string, Set<AbortController>>();
  private readonly reviews: EgressReviewDesk;
  private authority: Promise<EgressAuthority> | null = null;
  private admission: Promise<unknown> = Promise.resolve();
  private systems: Promise<unknown> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private memoryTimer: NodeJS.Timeout | null = null;
  private idleCheck: Promise<void> | null = null;
  private closed = false;

  constructor(config: UserComputerConfig, options: UserComputerManagerOptions = {}) {
    this.config = config;
    this.reviews = new EgressReviewDesk(config.projects?.network.reviewWaitMs ?? 0);
    this.docker = dockerCli(
      config.docker.executable,
      config.docker.host ? ["--host", config.docker.host] : [],
    );
    this.now = options.now ?? Date.now;
    this.firewall = options.firewall ?? null;
    this.availableMemoryBytes = options.availableMemoryBytes ?? (() => hostAvailableMemoryBytes());
    this.freeDiskBytes = options.freeDiskBytes ?? (() => hostFreeDiskBytes(config.stateDirectory));
  }

  private get sharedMemoryBytes(): number {
    return Math.floor(this.config.resources.memoryBytes / 2);
  }

  get policyDigest(): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          image: this.config.image.digest,
          runtime: this.config.runtime,
          resources: this.config.resources,
          cpuShares: CPU_SHARES_BELOW_SERVICES,
          sharedMemoryBytes: this.sharedMemoryBytes,
          disk: this.config.disk.mode,
          home: COMPUTER_HOME,
        }),
      )
      .digest("hex");
  }

  start(): void {
    if (this.idleTimer || this.closed) return;
    this.idleTimer = setInterval(() => {
      void this.stopIdle().catch(() => undefined);
      void this.relieveDisk().catch(() => undefined);
    }, this.config.idle.checkIntervalMs);
    this.idleTimer.unref();
    if (!this.config.projects) return;
    this.memoryTimer = setInterval(
      () => void this.watchLineMemory().catch(() => undefined),
      this.config.admission.pollMs,
    );
    this.memoryTimer.unref();
  }

  async watchLineMemory(): Promise<void> {
    for (const [key, entry] of this.entries) {
      if (entry.lineContainer === null) continue;
      const seen = await readLineMemory(entry.lineContainer);
      const before = entry.lineUse;
      if (!seen || (seen.usedBytes <= before.usedBytes && (before.ranOut || !seen.ranOut)))
        continue;
      entry.lineUse = {
        usedBytes: Math.max(before.usedBytes, seen.usedBytes),
        ranOut: before.ranOut || seen.ranOut,
      };
      const state = (await this.readState(key))?.project;
      if (state)
        await this.projectMemory(state.line).learn(
          entry.lineUse,
          state.memoryBytes ?? this.projects.resources.memoryBytes,
        );
    }
  }

  private projectMemory({ ownerId, project }: ProjectLine): ProjectMemory {
    const { memory } = this.baseFiles(projectKey(computerOwnerKey(ownerId), project));
    return new ProjectMemory(memory, {
      usualBytes: this.projects.resources.memoryBytes,
      mostBytes: Math.floor((totalmem() - this.config.admission.reserveBytes) / 2),
    });
  }

  private async resizeLine(key: string, entry: Entry, ranOut: boolean): Promise<boolean> {
    const state = (await this.readState(key))?.project;
    const use = { ...entry.lineUse, ranOut: entry.lineUse.ranOut || ranOut };
    entry.lineContainer = null;
    entry.lineUse = NOTHING_USED;
    if (!state) return false;
    const before = state.memoryBytes ?? this.projects.resources.memoryBytes;
    const memoryBytes = await this.projectMemory(state.line).learn(use, before);
    if (memoryBytes === before) return false;
    await this.writeState(key, { project: { ...state, memoryBytes } });
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.reviews.close();
    if (this.idleTimer) clearInterval(this.idleTimer);
    if (this.memoryTimer) clearInterval(this.memoryTimer);
    this.idleTimer = null;
    this.memoryTimer = null;
    await this.idleCheck;
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await entry.egress?.close();
        entry.egress = null;
        entry.egressHost = null;
      }),
    );
  }

  async exec(input: UserComputerExecInput): Promise<UserComputerExecResult> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    const request = execRequest(input, {
      now: this.now(),
      projects: this.config.projects !== undefined,
    });
    if (request.keptId === null) return this.execute(input, request);
    return this.followCommand(request.keptId, input.signal, (signal) =>
      this.execute({ ...input, signal }, request),
    );
  }

  private async execute(
    input: UserComputerExecInput,
    request: ReturnType<typeof execRequest>,
  ): Promise<UserComputerExecResult> {
    const runtime =
      input.runtime === undefined
        ? null
        : await resolveUnder(this.config.hostPaths.runtimeRoots, input.runtime);
    if (input.runtime !== undefined && !runtime)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "runtime");
    const kind = input.computer ?? "main";
    const target = this.target(input, kind);
    const ownerKey = target.key;
    const entry = this.entry(ownerKey);
    entry.activeCalls++;
    entry.lastActivityMs = this.now();
    try {
      const running = await this.withLock(entry, async () => {
        if (kind === "browser" && !entry.browserDataMoved) {
          const disk = await this.prepareDisk(ownerKey);
          await this.moveBrowserData(input.ownerId, disk.home);
          entry.browserDataMoved = true;
        }
        const draft =
          input.draft === undefined
            ? null
            : await this.openDraft(
                target.networkKey,
                input.draft,
                entry.activeCalls > 1,
                input.draftHeard,
              );
        return this.ensureRunning(
          { ...target, home: draft?.view ?? null },
          entry,
          request.deadlineMs,
          runtime,
        );
      });
      const egress = this.entry(target.networkKey).egress;
      if (!egress) throw new UserComputerError("COMPUTER_UNAVAILABLE", "出口代理没有准备好");
      if (input.signal?.aborted) throw new UserComputerError("COMPUTER_CANCELLED");
      const release = target.line ? () => {} : egress.allowlist.open(request.targets);
      try {
        return await this.run(running.containerId, egress.proxyUrl, input, request);
      } finally {
        release();
      }
    } finally {
      await this.endCall(ownerKey, entry);
    }
  }

  async attach(input: UserComputerAttachInput): Promise<UserComputerExecResult> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    const id = commandId(input);
    const deadlineMs = Math.max(deadlineOf(input.deadlineAt), this.now());
    assertOutputLimit(input.maxOutputBytes);
    const key = computerDraftKey(input.ownerId, input.draft);
    const entry = this.entry(key);
    entry.activeCalls++;
    entry.lastActivityMs = this.now();
    try {
      const containerId = await this.withLock(entry, async () => {
        const container = await this.inspect(computerNames(key).container);
        if (!container || container.State.Running) return container?.Id;
        await this.openDraft(
          computerOwnerKey(input.ownerId),
          input.draft,
          entry.activeCalls > 1,
          undefined,
        );
        await this.startContainer(
          key,
          container.Id,
          Math.max(deadlineMs, this.now() + this.config.commandTimeoutMs),
        );
        return container.Id;
      });
      if (!containerId) throw computerCommandUnknown();
      return await this.followCommand(id, input.signal, (signal) =>
        this.collectKept(containerId, id, input.maxOutputBytes, deadlineMs, signal),
      );
    } finally {
      await this.endCall(key, entry);
    }
  }

  async stopCommand(input: UserComputerStopInput): Promise<void> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    assertNames(input, ["ownerId", "draft"]);
    const { ownerId, draft, keep } = input;
    const known = keep === undefined ? [] : [commandId({ ownerId, draft, keep })];
    for (const id of known) this.dropFollowers(id);
    const container = await this.inspect(computerNames(computerDraftKey(ownerId, draft)).container);
    if (!container?.State.Running) return;
    const ids = keep === undefined ? await this.runningCommands(container.Id) : known;
    for (const id of ids) {
      this.dropFollowers(id);
      await this.stopExec(container.Id, id);
    }
  }

  private dropFollowers(id: string): void {
    for (const follower of this.followers.get(id) ?? []) follower.abort();
  }

  private async runningCommands(containerId: string): Promise<readonly string[]> {
    const listed = await this.command(["exec", containerId, ...listKeptCommands()]);
    return keptCommandIds(listed.stdout);
  }

  async adoptCommands(): Promise<number> {
    let adopted = 0;
    for (const container of await this.listComputers()) {
      const key = container.Config.Labels?.[LABEL] ?? "";
      if (!container.State.Running || !key.includes(DRAFT_KEY_MARK)) continue;
      for (const id of await this.runningCommands(container.Id)) {
        adopted++;
        const entry = this.entry(key);
        entry.activeCalls++;
        void this.docker(["exec", container.Id, ...watchKeptCommand(id)], {
          timeoutMs: WATCH_LIMIT_MS,
          maxOutputBytes: 1024,
        })
          .catch(() => undefined)
          .then(() => this.endCall(key, entry));
      }
    }
    return adopted;
  }

  private async followCommand<T>(
    id: string,
    signal: AbortSignal | undefined,
    follow: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const stopped = new AbortController();
    const followers = this.followers.get(id) ?? new Set<AbortController>();
    followers.add(stopped);
    this.followers.set(id, followers);
    try {
      return await follow(signal ? AbortSignal.any([signal, stopped.signal]) : stopped.signal);
    } finally {
      followers.delete(stopped);
      if (followers.size === 0) this.followers.delete(id);
    }
  }

  private async endCall(key: string, entry: Entry): Promise<void> {
    entry.activeCalls--;
    entry.lastActivityMs = this.now();
    await this.writeState(key, { lastActivityAt: new Date(entry.lastActivityMs) }).catch(
      () => undefined,
    );
  }

  private target(input: UserComputerExecInput, kind: UserComputerKind): ComputerTarget {
    if (input.project) {
      const line = { ownerId: input.ownerId, ...input.project };
      return this.lineTarget(line);
    }
    if (input.draft !== undefined)
      return {
        key: computerDraftKey(input.ownerId, input.draft),
        networkKey: computerOwnerKey(input.ownerId),
        home: null,
        line: null,
      };
    const key = computerKey(input.ownerId, kind);
    return { key, networkKey: key, home: null, line: null };
  }

  private lineTarget(line: ProjectLine): ComputerTarget {
    const key = projectLineKey(computerOwnerKey(line.ownerId), line.project, line.line);
    return { key, networkKey: key, home: null, line };
  }

  async door(input: UserComputerDoorInput, stream: Duplex): Promise<void> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    const { ownerId, project, line, port } = input;
    const target = this.projectLine({ ownerId, project, line });
    if (!Number.isInteger(port) || port < 1 || port > 65_535)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "port");
    const names = computerNames(target.key);
    const entry = this.entry(target.key);
    entry.activeCalls++;
    entry.lastActivityMs = this.now();
    try {
      const container = await this.inspect(names.container);
      if (!container?.State.Running)
        throw new UserComputerError("COMPUTER_PROGRAM_NOT_RUNNING", "电脑在休眠");
      if (!entry.egress)
        await this.withLock(entry, () =>
          this.ensureRunning(target, entry, this.now() + this.config.commandTimeoutMs, null),
        );
      const address = Object.values(container.NetworkSettings?.Networks ?? {})
        .map(({ IPAddress }) => IPAddress)
        .find(Boolean);
      if (!address) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑没有网络地址");
      const program = await connectToProgram(address, port, this.config.commandTimeoutMs);
      if (stream.destroyed) {
        program.destroy();
        return;
      }
      stream.write(`${JSON.stringify({ ok: true, result: {} })}\n`);
      await join(stream, program);
    } finally {
      entry.activeCalls--;
      entry.lastActivityMs = this.now();
    }
  }

  async live(input: UserComputerLiveInput, stream: UserComputerLiveStream): Promise<void> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    const first = liveRequest(input);
    const ownerKey = computerKey(input.ownerId, "browser");
    const names = computerNames(ownerKey);
    const entry = this.entry(ownerKey);
    entry.activeCalls++;
    entry.lastActivityMs = this.now();
    try {
      const running = await this.withLock(entry, async () => {
        const container = await this.inspect(names.container);
        if (!container?.State.Running && first.open === undefined) return null;
        return this.ensureRunning(
          { key: ownerKey, networkKey: ownerKey, home: null, line: null },
          entry,
          this.now() + this.config.commandTimeoutMs,
          null,
        );
      });
      const egress = entry.egress;
      if (!running || !egress) {
        if (!stream.destroyed)
          stream.end(`${JSON.stringify({ type: "end", reason: "BROWSER_NO_PAGE" })}\n`);
        return;
      }
      const execId = randomUUID();
      const environment: Record<string, string> = {
        [EXEC_ID_VARIABLE]: execId,
        HOME: COMPUTER_HOME,
        HTTP_PROXY: egress.proxyUrl,
        HTTPS_PROXY: egress.proxyUrl,
      };
      await new Promise<void>((resolve) => {
        const child = spawn(
          this.config.docker.executable,
          [
            ...(this.config.docker.host ? ["--host", this.config.docker.host] : []),
            "exec",
            "--interactive",
            ...Object.keys(environment)
              .sort()
              .flatMap((name) => ["--env", name]),
            running.containerId,
            BROWSER_PROGRAM,
            "live",
          ],
          {
            env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ...environment },
            stdio: ["pipe", "pipe", "ignore"],
          },
        );
        let buffer = "";
        let stopping: NodeJS.Timeout | null = null;
        const hangUp = () => {
          if (stopping) return;
          child.stdin.end();
          stopping = setTimeout(() => {
            void this.stopExec(running.containerId, execId).finally(() => child.kill("SIGKILL"));
          }, CLIENT_GRACE_MS);
        };
        child.stdin.on("error", () => undefined);
        child.stdin.write(`${JSON.stringify(first)}\n`);
        child.stdout.on("data", (chunk: Buffer) => {
          if (!stream.destroyed) stream.write(chunk);
        });
        stream.on("data", (chunk) => {
          buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          for (;;) {
            const end = buffer.indexOf("\n");
            if (end < 0) break;
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            entry.lastActivityMs = this.now();
            child.stdin.write(`${line}\n`);
          }
          if (buffer.length > LIVE_LINE_LIMIT) hangUp();
        });
        stream.on("close", hangUp);
        child.on("error", () => resolve());
        child.on("close", () => {
          if (stopping) clearTimeout(stopping);
          if (!stream.destroyed) stream.end();
          resolve();
        });
      });
    } finally {
      entry.activeCalls--;
      entry.lastActivityMs = this.now();
    }
  }

  async seedWorkspace(input: UserComputerSeedInput): Promise<UserComputerSeedResult> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
    const source = await resolveUnder(this.config.hostPaths.seedRoots, input.source);
    if (!source) throw new UserComputerError("COMPUTER_REQUEST_INVALID", "source");
    const ownerKey = computerOwnerKey(input.ownerId);
    const entry = this.entry(ownerKey);
    return this.withLock(entry, async () => {
      const disk = await this.prepareDisk(ownerKey);
      const target = path.join(disk.home, WORKSPACE_DIRECTORY);
      if (
        await lstat(target).then(
          () => true,
          () => false,
        )
      ) {
        const state = await this.readState(ownerKey);
        return {
          copied: false,
          seededFrom: state?.seededFrom ?? null,
          seededAt: state?.seededAt ?? null,
        };
      }
      const partial = path.join(disk.home, `.${WORKSPACE_DIRECTORY}.seed-partial`);
      await rm(partial, { recursive: true, force: true });
      await this.host("cp", ["-a", "--no-preserve=ownership", "--", `${source}/.`, partial])
        .then(() => dropHostReservedEntries(partial))
        .catch(async (cause: unknown) => {
          await rm(partial, { recursive: true, force: true }).catch(() => undefined);
          throw new UserComputerError(
            "COMPUTER_SEED_FAILED",
            `把 ${source} 复制进电脑失败：${cause instanceof Error ? cause.message : String(cause)}`,
          );
        });
      await rename(partial, target);
      const seededAt = new Date(this.now());
      await this.writeState(ownerKey, { seededFrom: source, seededAt });
      return { copied: true, seededFrom: source, seededAt: seededAt.toISOString() };
    });
  }

  async settleDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult> {
    return this.finishDraft(input, false);
  }

  async closeDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult> {
    return this.finishDraft(input, true);
  }

  private async finishDraft(
    input: UserComputerDraftInput,
    close: boolean,
  ): Promise<UserComputerDraftSettleResult> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    this.validateDraft(input);
    const ownerKey = computerOwnerKey(input.ownerId);
    const key = computerDraftKey(input.ownerId, input.draft);
    const paths = draftPaths(this.config.stateDirectory, ownerKey, draftKey(input.draft));
    const entry = this.entry(key);
    return this.withLock(entry, async () => {
      if (!(await draftExists(paths))) return { changes: [], truncated: false, pendingUntil: null };
      const lower = (await this.prepareDisk(ownerKey)).home;
      const result = await settleDraft({
        lower,
        paths,
        settleId: input.settleId,
        report: input.report,
        othersRunning: entry.activeCalls > 0,
        ...(input.hold === undefined ? {} : { hold: input.hold }),
        pendingUntil: new Date(this.now() + this.config.idle.draftAbandonAfterMs).toISOString(),
      }).catch((cause: unknown) => {
        throw new UserComputerError(
          "COMPUTER_DRAFT_FAILED",
          `草稿收进真文件失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      });
      if (close) {
        if (await hasPendingChanges(paths)) await this.retireDraftComputer(key, paths);
        else await this.discardDraft(key, paths);
      }
      return result;
    });
  }

  async readDraftNews(input: UserComputerDraftNewsInput): Promise<UserComputerDraftNews> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    for (const name of ["ownerId", "draft"] as const)
      if (typeof input[name] !== "string" || input[name].trim() === "")
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", name);
    if (!reportsPaths(input.report))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "report");
    if (!listsNews(input.heard)) throw new UserComputerError("COMPUTER_REQUEST_INVALID", "heard");
    return draftNews({
      paths: draftPaths(
        this.config.stateDirectory,
        computerOwnerKey(input.ownerId),
        draftKey(input.draft),
      ),
      othersRunning: this.entry(computerDraftKey(input.ownerId, input.draft)).activeCalls > 0,
      report: input.report,
      heard: input.heard,
    });
  }

  async inspectTrialDraft(
    input: UserComputerTrialDraftInput & { readonly report: UserComputerDraftReport },
  ): Promise<UserComputerTrialDraftChanges> {
    this.validateReport(input.report);
    return this.onTrialDraft(input, async (key, paths, ownerKey) => {
      await this.command(["container", "rm", "--force", computerNames(key).container]);
      await this.openDraft(ownerKey, input.draft, false, undefined);
      return inspectDraft({
        lower: (await this.prepareDisk(ownerKey)).home,
        paths,
        report: input.report,
      });
    }).then((changes) => changes ?? { changes: [], truncated: false });
  }

  async readTrialDraftFile(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile> {
    if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 0)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "maxBytes");
    return this.onTrialDraft(input, (_key, paths) =>
      readDraftFile({
        paths,
        scope: input.scope,
        path: input.path,
        maxBytes: input.maxBytes,
      }),
    ).then((file) => file ?? { content: null, truncated: false });
  }

  async dropTrialDraft(input: UserComputerTrialDraftInput): Promise<{ readonly dropped: boolean }> {
    return this.onTrialDraft(input, async (key, paths) => {
      await this.discardDraft(key, paths);
      return { dropped: true };
    }).then((dropped) => dropped ?? { dropped: false });
  }

  private async onTrialDraft<T>(
    input: UserComputerTrialDraftInput,
    act: (key: string, paths: DraftPaths, ownerKey: string) => Promise<T>,
  ): Promise<T | undefined> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
    if (!isTrialDraft(input.draft) || input.draft.includes("\0"))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "draft");
    const ownerKey = computerOwnerKey(input.ownerId);
    const key = computerDraftKey(input.ownerId, input.draft);
    const paths = draftPaths(this.config.stateDirectory, ownerKey, draftKey(input.draft));
    return this.withLock(this.entry(key), async () => {
      if (!(await draftExists(paths))) return undefined;
      return act(key, paths, ownerKey).catch((cause: unknown) => {
        if (cause instanceof UserComputerError) throw cause;
        throw new UserComputerError(
          "COMPUTER_DRAFT_FAILED",
          `处理试跑的草稿失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      });
    });
  }

  async applyDraftChange(
    input: UserComputerDraftPathInput & { readonly hashLimitBytes: number },
  ): Promise<UserComputerDraftApplyResult> {
    return this.onPendingChange(input, async (paths, lower) => {
      if (!Number.isSafeInteger(input.hashLimitBytes) || input.hashLimitBytes < 0)
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", "hashLimitBytes");
      return applyPendingChange({
        lower,
        paths,
        scope: input.scope,
        path: input.path,
        hashLimitBytes: input.hashLimitBytes,
        timeoutMs: this.config.commandTimeoutMs,
      });
    });
  }

  async dropDraftChange(input: UserComputerDraftPathInput): Promise<{ readonly dropped: boolean }> {
    return this.onPendingChange(input, async (paths, lower) => ({
      dropped: await dropPendingChange({
        lower,
        paths,
        scope: input.scope,
        path: input.path,
        timeoutMs: this.config.commandTimeoutMs,
      }),
    }));
  }

  async readDraftChange(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile> {
    return this.onPendingChange(input, async (paths) => {
      if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 0)
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", "maxBytes");
      return readPendingFile({
        paths,
        scope: input.scope,
        path: input.path,
        maxBytes: input.maxBytes,
      });
    });
  }

  private async onPendingChange<T>(
    input: UserComputerDraftPathInput,
    act: (paths: DraftPaths, lower: string) => Promise<T>,
  ): Promise<T> {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
    for (const name of ["draft", "path"] as const)
      if (typeof input[name] !== "string" || input[name] === "" || input[name].includes("\0"))
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", name);
    if (typeof input.scope !== "string")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "scope");
    const ownerKey = computerOwnerKey(input.ownerId);
    const paths = draftPaths(this.config.stateDirectory, ownerKey, draftKey(input.draft));
    return this.withLock(this.entry(computerDraftKey(input.ownerId, input.draft)), async () => {
      const lower = (await this.prepareDisk(ownerKey)).home;
      return act(paths, lower).catch((cause: unknown) => {
        if (cause instanceof UserComputerError) throw cause;
        throw new UserComputerError(
          "COMPUTER_DRAFT_FAILED",
          `处理待同意的改动失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      });
    });
  }

  private validateDraft(input: UserComputerDraftInput) {
    if (typeof input.ownerId !== "string" || input.ownerId.trim() === "")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "ownerId");
    for (const name of ["draft", "settleId"] as const)
      if (typeof input[name] !== "string" || input[name] === "" || input[name].includes("\0"))
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", name);
    if (isTrialDraft(input.draft))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "试跑的草稿不收进真文件");
    this.validateReport(input.report);
    const hold = input.hold;
    if (
      hold !== undefined &&
      (!hold ||
        !Array.isArray(hold.modify) ||
        !Array.isArray(hold.remove) ||
        [...hold.modify, ...hold.remove].some(
          (file) =>
            typeof file !== "string" ||
            file === "" ||
            file.startsWith("/") ||
            file.split("/").some((part) => part === ".." || part === ""),
        ))
    )
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "hold");
  }

  private validateReport(report: UserComputerDraftReport) {
    if (
      !reportsPaths(report) ||
      !Number.isSafeInteger(report.hashLimitBytes) ||
      report.hashLimitBytes < 0
    )
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "report");
  }

  private async openDraft(
    ownerKey: string,
    draft: string,
    othersRunning: boolean,
    heard: readonly string[] | undefined,
  ): Promise<DraftPaths> {
    await this.prepareDisk(ownerKey);
    await prepareDraftStore({
      stateDirectory: this.config.stateDirectory,
      ownerKey,
      mode: this.config.disk.mode,
      sizeBytes: this.config.disk.draftSizeBytes,
      timeoutMs: this.config.commandTimeoutMs,
    }).catch((cause: unknown) => {
      throw new UserComputerError(
        "COMPUTER_START_FAILED",
        `准备草稿盘失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    });
    const paths = draftPaths(this.config.stateDirectory, ownerKey, draftKey(draft));
    const lower = computerDiskPaths(this.config.stateDirectory, ownerKey).home;
    await mountDraft({
      lower,
      paths,
      openedAt: new Date(this.now()).toISOString(),
      timeoutMs: this.config.commandTimeoutMs,
    }).catch((cause: unknown) => {
      throw new UserComputerError(
        "COMPUTER_START_FAILED",
        `叠草稿层失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    });
    await refreshDraft({
      lower,
      paths,
      timeoutMs: this.config.commandTimeoutMs,
      othersRunning,
      ...(heard === undefined ? {} : { heard }),
    }).catch((cause: unknown) => {
      throw new UserComputerError(
        "COMPUTER_DRAFT_FAILED",
        `把别的任务存好的文件换进草稿失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    });
    return paths;
  }

  private async retireDraftComputer(key: string, paths: DraftPaths): Promise<void> {
    const entry = this.entry(key);
    await this.command(["container", "rm", "--force", computerNames(key).container]);
    await retireDraft(paths, this.config.commandTimeoutMs);
    if (entry.activeCalls === 0) this.entries.delete(key);
  }

  private async discardDraft(key: string, paths: DraftPaths): Promise<void> {
    const entry = this.entry(key);
    await this.command(["container", "rm", "--force", computerNames(key).container]);
    await removeDraft(paths, this.config.commandTimeoutMs);
    if (entry.activeCalls === 0) this.entries.delete(key);
  }

  async discardAbandonedDrafts(): Promise<readonly string[]> {
    const discarded: string[] = [];
    const computers = path.join(this.config.stateDirectory, "computers");
    for (const ownerKey of await readdir(computers).catch(() => [] as string[])) {
      if (ownerKey.includes("-")) continue;
      const store = draftStoreRoot(this.config.stateDirectory, ownerKey);
      for (const key of await readdir(store).catch(() => [] as string[])) {
        if (!/^[a-f0-9]{16}$/.test(key)) continue;
        const paths = draftPaths(this.config.stateDirectory, ownerKey, key);
        const computer = `${ownerKey}-draft-${key}`;
        const entry = this.entries.get(computer);
        const touched = await stat(paths.state).then(
          (info) => info.mtimeMs,
          () => 0,
        );
        const last = Math.max(entry?.lastActivityMs ?? 0, touched);
        if ((entry?.activeCalls ?? 0) > 0) continue;
        if (this.now() - last < this.config.idle.draftAbandonAfterMs) continue;
        await this.withLock(this.entry(computer), async () => {
          if (this.entry(computer).activeCalls > 0) return;
          await this.discardDraft(computer, paths);
          discarded.push(computer);
        });
      }
    }
    return discarded;
  }

  private get projects(): ProjectComputersConfig {
    if (!this.config.projects)
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "这台机器没有配置项目电脑");
    return this.config.projects;
  }

  private projectLine(line: ProjectLine): ComputerTarget {
    if (this.closed) throw new UserComputerError("COMPUTER_UNAVAILABLE", "电脑管理已关闭");
    void this.projects;
    if (!isProjectLine(line)) throw new UserComputerError("COMPUTER_REQUEST_INVALID", "project");
    return this.lineTarget(line);
  }

  async resumeProjects(): Promise<readonly string[]> {
    if (!this.config.projects) return [];
    const resumed: string[] = [];
    for (const container of await this.listComputers()) {
      const key = container.Config.Labels?.[LABEL] ?? "";
      const project = (await this.readState(key))?.project;
      if (!project) continue;
      await thawProjectDisk(
        computerDiskPaths(this.config.stateDirectory, key),
        this.config.commandTimeoutMs,
      );
      if (!container.State.Running) continue;
      const entry = this.entry(key);
      await this.withLock(entry, async () => {
        const { gateway, subnet } = await this.ensureNetwork(
          key,
          computerNames(key).network,
          project.line,
        );
        await this.installTrust(key, entry, container.Id);
        await this.ensureEgress(key, entry, gateway, subnet, project.line);
      });
      resumed.push(key);
    }
    await this.dropUnusedSystems();
    return resumed;
  }

  private async dropUnusedSystems(): Promise<void> {
    const keep = new Set<string>([this.projects.image.digest]);
    const computers = path.join(this.config.stateDirectory, "computers");
    for (const key of await readdir(computers).catch(() => [] as string[])) {
      const image = (await this.readState(key))?.project?.image;
      if (image) keep.add(image.digest);
    }
    const bases = path.join(this.config.stateDirectory, "projects");
    for (const key of await readdir(bases).catch(() => [] as string[])) {
      const base = await this.readBase(key);
      if (base) keep.add(base.image.digest);
    }
    await dropUnusedProjectSystems({
      stateDirectory: this.config.stateDirectory,
      keep,
      docker: (args, timeoutMs) => this.command(args, timeoutMs),
    });
  }

  async keepProjectLine(line: ProjectLine): Promise<{ readonly kept: boolean }> {
    const target = this.projectLine(line);
    const entry = this.entry(target.key);
    return this.withLock(entry, async () => {
      const state = (await this.readState(target.key))?.project;
      if (!state) return { kept: false };
      if (this.config.disk.mode !== "loop")
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", "只有独立磁盘的电脑能留作起点");
      const disk = await this.prepareDisk(target.key, this.projects.disk.sizeBytes);
      const base = this.baseFiles(projectKey(computerOwnerKey(line.ownerId), line.project));
      await copyFrozenDisk({
        mountpoint: disk.home,
        image: disk.image,
        target: base.disk,
        freezeTimeoutMs: this.config.commandTimeoutMs,
      });
      await writeFile(
        base.state,
        `${JSON.stringify({ image: state.image, keptAt: new Date(this.now()).toISOString() } satisfies ProjectBase)}\n`,
        { mode: 0o600 },
      );
      return { kept: true };
    });
  }

  async limitProjectLine({
    sites,
    ...line
  }: ProjectLineLimit): Promise<{ readonly sites: readonly string[] }> {
    const target = this.projectLine(line);
    const wanted = limitedSites(sites);
    const entry = this.entry(target.key);
    return this.withLock(entry, async () => {
      await this.admitDisk(line, target.key);
      const state = await this.lineState(target.key, line);
      if (state.sites && wanted.some((site) => !state.sites?.includes(site)))
        throw new UserComputerError("COMPUTER_REQUEST_INVALID", "已经限定的网站只能减少");
      await entry.egress?.close();
      entry.egress = null;
      await this.writeState(target.key, { project: { ...state, sites: wanted } });
      return { sites: wanted };
    });
  }

  async readProjectTraffic(line: ProjectLine): Promise<EgressTraffic> {
    const { key } = this.projectLine(line);
    const log =
      this.entries.get(key)?.traffic ?? (await EgressTrafficLog.open(this.trafficFile(key)));
    return log.read();
  }

  async closeProjectLine(line: ProjectLine): Promise<{ readonly closed: boolean }> {
    const target = this.projectLine(line);
    if (!(await this.readState(target.key))) return { closed: false };
    await this.deleteOne(target.key);
    await this.dropUnusedSystems();
    return { closed: true };
  }

  async closeProject(
    project: Pick<ProjectLine, "ownerId" | "project">,
  ): Promise<{ readonly closed: number }> {
    this.projectLine({ ...project, line: "all" });
    const key = projectKey(computerOwnerKey(project.ownerId), project.project);
    const closed = await this.closeLinesUnder(key);
    await rm(path.dirname(this.baseFiles(key).disk), { recursive: true, force: true });
    await this.dropUnusedSystems();
    return { closed };
  }

  private async closeLinesUnder(prefix: string): Promise<number> {
    let closed = 0;
    const computers = path.join(this.config.stateDirectory, "computers");
    for (const key of await readdir(computers).catch(() => [] as string[])) {
      if (!key.startsWith(`${prefix}-`)) continue;
      await this.deleteOne(key);
      closed++;
    }
    return closed;
  }

  private baseFiles(key: string) {
    const root = path.join(this.config.stateDirectory, "projects", key);
    return {
      disk: path.join(root, "disk.img"),
      state: path.join(root, "state.json"),
      memory: path.join(root, "memory.json"),
    };
  }

  private async readBase(key: string): Promise<ProjectBase | null> {
    const text = await readFile(this.baseFiles(key).state, "utf8").catch(() => null);
    return text === null ? null : (JSON.parse(text) as ProjectBase);
  }

  private projectSystem(image: UserComputerConfig["image"]) {
    const work = this.systems
      .catch(() => undefined)
      .then(async () => {
        await this.ensureImage(image);
        return prepareProjectSystem({
          stateDirectory: this.config.stateDirectory,
          image: image.digest,
          imageRef: this.imageRef(image),
          docker: (args, timeoutMs) => this.command(args, timeoutMs),
          timeoutMs: DISK_COPY_MS,
        });
      });
    this.systems = work;
    return work;
  }

  private async runningLineDisks(): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    for (const container of await this.listComputers()) {
      const key = container.Config.Labels?.[LABEL] ?? "";
      if (container.State.Running && isLineKey(key))
        sizes.set(
          key,
          await allocatedBytes(computerDiskPaths(this.config.stateDirectory, key).image),
        );
    }
    return sizes;
  }

  private async admitDisk(line: ProjectLine, key: string): Promise<void> {
    if (this.config.disk.mode !== "loop") return;
    const running = await this.runningLineDisks();
    if (running.has(key)) return;
    const { startBytes, reserveBytes } = this.projects.disk;
    const { image } = computerDiskPaths(this.config.stateDirectory, key);
    const opened = (await this.readState(key))?.project !== undefined;
    const base = projectKey(computerOwnerKey(line.ownerId), line.project);
    const { neededBytes, roomBytes, enough } = decideDiskRoom({
      freeBytes: await this.freeDiskBytes(),
      reserveBytes,
      startBytes,
      ownBytes: await allocatedBytes(image),
      copyBytes: opened ? 0 : await allocatedBytes(this.baseFiles(base).disk),
      runningLineBytes: [...running.values()],
    });
    if (!enough)
      throw new UserComputerError(
        "COMPUTER_WAITING_FOR_DISK",
        `等磁盘：开这台项目电脑要 ${mebibytes(neededBytes)} MiB，现在能用 ${mebibytes(roomBytes)} MiB`,
      );
  }

  async relieveDisk(): Promise<string | null> {
    if (this.config.disk.mode !== "loop" || !this.config.projects) return null;
    const before = this.lineDisks;
    const now = { atMs: this.now(), bytes: await this.runningLineDisks() };
    this.lineDisks = now;
    const freeBytes = await this.freeDiskBytes();
    if (freeBytes >= this.projects.disk.reserveBytes) return null;
    const key = fillingTheDisk({
      before,
      now,
      freeBytes,
      sampledEveryMs: this.config.idle.checkIntervalMs,
    });
    if (key === null) return null;
    const entry = this.entry(key);
    await this.withLock(entry, () => this.stopComputer(key, entry));
    process.stderr.write(
      `${JSON.stringify({ component: "user-computers", event: "computer.stopped_for_disk", computer: key, freeMiB: mebibytes(freeBytes) })}\n`,
    );
    return key;
  }

  private async lineState(key: string, line: ProjectLine): Promise<ProjectState> {
    const existing = (await this.readState(key))?.project;
    if (existing) return existing;
    const settings = this.projects;
    const files = computerDiskPaths(this.config.stateDirectory, key);
    const baseKey = projectKey(computerOwnerKey(line.ownerId), line.project);
    const base = this.config.disk.mode === "loop" ? await this.readBase(baseKey) : null;
    if (this.config.disk.mode === "loop") {
      await mkdir(path.dirname(files.image), { recursive: true, mode: 0o700 });
      if (base) {
        const partial = `${files.image}.base-partial`;
        await copyDisk(this.baseFiles(baseKey).disk, partial);
        await rename(partial, files.image);
      }
    }
    const state: ProjectState = {
      line,
      image: base?.image ?? settings.image,
      egressToken: newEgressToken(),
      memoryBytes: await this.projectMemory(line).bytes(),
    };
    await this.writeState(key, { project: state });
    return state;
  }

  private async prepareLine(target: ComputerTarget & { readonly line: ProjectLine }) {
    const { line, key } = target;
    const settings = this.projects;
    try {
      await this.admitDisk(line, key);
      const state = await this.lineState(key, line);
      const disk = await this.prepareDisk(key, settings.disk.sizeBytes);
      const system = await this.projectSystem(state.image);
      const mounts = await mountProjectSystem({
        disk,
        system,
        timeoutMs: this.config.commandTimeoutMs,
      });
      const { trustDirectory } = await this.egressAuthority();
      return {
        home: projectHome(disk),
        profile: this.projectProfile(state, [
          ...mounts,
          { source: trustDirectory, target: TRUST_MOUNT, readOnly: true },
        ]),
      } satisfies PreparedLine;
    } catch (cause) {
      if (cause instanceof UserComputerError) throw cause;
      throw new UserComputerError(
        "COMPUTER_START_FAILED",
        `准备项目电脑的磁盘失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  private projectProfile(
    { image, memoryBytes: sized }: ProjectState,
    mounts: readonly ProjectMount[],
  ): ComputerProfile {
    const { resources } = this.projects;
    const memoryBytes = sized ?? resources.memoryBytes;
    const limits = [
      "--memory",
      String(memoryBytes),
      "--memory-swap",
      String(memoryBytes),
      "--cpus",
      String(availableParallelism()),
      "--cpu-shares",
      String(resources.cpuShares),
      "--pids-limit",
      String(resources.maxProcesses),
      "--oom-score-adj",
      String(resources.oomScoreAdjust),
      "--shm-size",
      String(resources.sharedMemoryBytes),
      "--read-only",
      "--tmpfs",
      `/run:rw,size=${resources.runBytes},mode=0755`,
    ];
    const command = ["tini", "--", "sleep", "infinity"];
    return {
      image,
      policy: createHash("sha256")
        .update(
          JSON.stringify({
            image: image.digest,
            runtime: this.config.runtime,
            limits,
            mounts: mounts.map((mount) => mount.target),
            command,
          }),
        )
        .digest("hex"),
      limits,
      mounts,
      command,
      startBytes: memoryBytes,
    };
  }

  async status(): Promise<readonly UserComputerStatus[]> {
    const containers = await this.listComputers();
    const states = await Promise.all(
      containers.map(async (container) => {
        const ownerKey = container.Config.Labels?.[LABEL] ?? "";
        const state = await this.readState(ownerKey);
        const entry = this.entries.get(ownerKey);
        return {
          ownerKey,
          state: container.State.Running ? ("running" as const) : ("stopped" as const),
          activeCalls: entry?.activeCalls ?? 0,
          lastActivityAt: entry
            ? new Date(entry.lastActivityMs).toISOString()
            : (state?.lastActivityAt ?? null),
          lastStartedAt: state?.lastStartedAt ?? null,
          memoryBytes: container.State.Running ? await computerMemoryBytes(container.Id) : null,
        };
      }),
    );
    return states.sort((a, b) => (a.ownerKey < b.ownerKey ? -1 : 1));
  }

  async staleComputers(): Promise<readonly string[]> {
    const cutoff = this.now() - this.config.idle.staleAfterMs;
    const stale: string[] = [];
    for (const computer of await this.status()) {
      if (computer.state === "running") continue;
      const last = Date.parse(computer.lastStartedAt ?? computer.lastActivityAt ?? "");
      if (Number.isFinite(last) && last < cutoff) stale.push(computer.ownerKey);
    }
    return stale;
  }

  async deleteComputer(ownerId: string): Promise<void> {
    const ownerKey = computerOwnerKey(ownerId);
    const store = draftStoreRoot(this.config.stateDirectory, ownerKey);
    for (const key of await readdir(store).catch(() => [] as string[])) {
      if (!/^[a-f0-9]{16}$/.test(key)) continue;
      const computer = `${ownerKey}-draft-${key}`;
      await this.withLock(this.entry(computer), async () => {
        if (this.entry(computer).activeCalls > 0)
          throw new UserComputerError("COMPUTER_UNAVAILABLE", "这台电脑正在用，不能删");
        await this.discardDraft(computer, draftPaths(this.config.stateDirectory, ownerKey, key));
      });
    }
    await releaseDraftStore({
      stateDirectory: this.config.stateDirectory,
      ownerKey,
      timeoutMs: this.config.commandTimeoutMs,
    });
    await this.closeLinesUnder(`${ownerKey}-project`);
    const bases = path.join(this.config.stateDirectory, "projects");
    for (const key of await readdir(bases).catch(() => [] as string[]))
      if (key.startsWith(`${ownerKey}-project-`))
        await rm(path.join(bases, key), { recursive: true, force: true });
    for (const kind of USER_COMPUTER_KINDS) await this.deleteOne(computerKey(ownerId, kind));
  }

  private async deleteOne(ownerKey: string): Promise<void> {
    const entry = this.entry(ownerKey);
    await this.withLock(entry, async () => {
      if (entry.activeCalls > 0)
        throw new UserComputerError("COMPUTER_UNAVAILABLE", "这台电脑正在用，不能删");
      const names = computerNames(ownerKey);
      await entry.egress?.close();
      entry.egress = null;
      entry.egressHost = null;
      await entry.traffic?.close();
      await this.command(["container", "rm", "--force", names.container]);
      await this.command(["network", "rm", names.network]);
      await unmountProjectSystem(
        computerDiskPaths(this.config.stateDirectory, ownerKey),
        this.config.commandTimeoutMs,
      );
      await removeComputerDisk({
        stateDirectory: this.config.stateDirectory,
        ownerKey,
        timeoutMs: this.config.commandTimeoutMs,
      });
      this.entries.delete(ownerKey);
    });
  }

  async stopIdle(): Promise<readonly string[]> {
    if (this.idleCheck) {
      await this.idleCheck;
      return [];
    }
    const stopped: string[] = [];
    const check = (async () => {
      for (const container of await this.listComputers()) {
        if (!container.State.Running) continue;
        const ownerKey = container.Config.Labels?.[LABEL];
        if (!ownerKey) continue;
        const entry = this.entry(ownerKey);
        if (entry.activeCalls > 0) continue;
        const stopAfterMs = entry.lineUse.ranOut
          ? this.projects.keepAfterUseMs
          : this.stopAfterMs(ownerKey);
        if (this.now() - entry.lastActivityMs < stopAfterMs) continue;
        await this.withLock(entry, async () => {
          if (entry.activeCalls > 0) return;
          if (this.now() - entry.lastActivityMs < stopAfterMs) return;
          await this.stopComputer(ownerKey, entry);
          stopped.push(ownerKey);
        });
      }
      for (const discarded of await this.discardAbandonedDrafts())
        process.stderr.write(
          `${JSON.stringify({ component: "user-computers", event: "computer.draft_abandoned", computer: discarded })}\n`,
        );
    })();
    this.idleCheck = check.finally(() => {
      this.idleCheck = null;
    });
    await this.idleCheck;
    return stopped;
  }

  private stopAfterMs(ownerKey: string): number {
    const { stopAfterMs, browserStopAfterMs } = this.config.idle;
    return isBrowserKey(ownerKey) ? browserStopAfterMs : stopAfterMs;
  }

  private entry(ownerKey: string): Entry {
    let entry = this.entries.get(ownerKey);
    if (!entry) {
      entry = {
        activeCalls: 0,
        lastActivityMs: this.now(),
        egress: null,
        egressHost: null,
        lock: Promise.resolve(),
        browserDataMoved: false,
        traffic: null,
        lineContainer: null,
        lineUse: NOTHING_USED,
      };
      this.entries.set(ownerKey, entry);
    }
    return entry;
  }

  private async withLock<T>(entry: Entry, task: () => Promise<T>): Promise<T> {
    const previous = entry.lock;
    let release = () => {};
    entry.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private async moveBrowserData(ownerId: string, browserHome: string): Promise<void> {
    const mainKey = computerOwnerKey(ownerId);
    const mainDisk = computerDiskPaths(this.config.stateDirectory, mainKey);
    if (!(await present(this.config.disk.mode === "loop" ? mainDisk.image : mainDisk.home))) return;
    const main = this.entry(mainKey);
    await this.withLock(main, async () => {
      const source = path.join((await this.prepareDisk(mainKey)).home, BROWSER_DATA_DIRECTORY);
      if (!(await present(source))) return;
      await this.stopMainBrowser(mainKey, main);
      const target = path.join(browserHome, BROWSER_DATA_DIRECTORY);
      const sourceProfile = path.join(source, BROWSER_PROFILE_DIRECTORY);
      const targetProfile = path.join(target, BROWSER_PROFILE_DIRECTORY);
      if ((await present(sourceProfile)) && !(await present(targetProfile))) {
        await mkdir(target, { recursive: true, mode: 0o700 });
        const partial = path.join(target, `.${BROWSER_PROFILE_DIRECTORY}.move-partial`);
        await rm(partial, { recursive: true, force: true });
        await this.host("cp", ["-a", "--", sourceProfile, partial]).catch(
          async (cause: unknown) => {
            await rm(partial, { recursive: true, force: true }).catch(() => undefined);
            throw new UserComputerError(
              "COMPUTER_START_FAILED",
              `把浏览器登录状态搬进浏览器电脑失败：${cause instanceof Error ? cause.message : String(cause)}`,
            );
          },
        );
        await rename(partial, targetProfile);
      }
      await rm(source, { recursive: true, force: true });
    });
  }

  private async stopMainBrowser(mainKey: string, main: Entry): Promise<void> {
    const names = computerNames(mainKey);
    const container = await this.inspect(names.container);
    if (!container?.State.Running) return;
    const stopped = await this.command(
      [
        "exec",
        names.container,
        "timeout",
        "-k",
        String(KILL_AFTER_SECONDS),
        String(BROWSER_STOP_SECONDS),
        BROWSER_PROGRAM,
        "stop",
      ],
      (BROWSER_STOP_SECONDS + KILL_AFTER_SECONDS) * 1000 + CLIENT_GRACE_MS,
    );
    if (stopped.exitCode === 0) return;
    if (main.activeCalls > 0)
      throw new UserComputerError(
        "COMPUTER_UNAVAILABLE",
        "跑命令的电脑正在用，浏览器登录状态还没搬到浏览器电脑，稍后再试",
      );
    await this.stopComputer(mainKey, main);
  }

  private prepareDisk(
    ownerKey: string,
    sizeBytes = this.config.disk.sizeBytes,
  ): Promise<ComputerDisk> {
    return prepareComputerDisk({
      stateDirectory: this.config.stateDirectory,
      ownerKey,
      mode: this.config.disk.mode,
      sizeBytes,
      timeoutMs: this.config.commandTimeoutMs,
    }).catch((cause: unknown) => {
      throw new UserComputerError(
        "COMPUTER_START_FAILED",
        `准备磁盘失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    });
  }

  private async ensureRunning(
    target: ComputerTarget,
    entry: Entry,
    deadlineMs: number,
    runtime: string | null,
  ): Promise<{ readonly containerId: string; readonly gateway: string }> {
    const ownerKey = target.key;
    const names = {
      container: computerNames(ownerKey).container,
      network: computerNames(target.networkKey).network,
    };
    const prepared = target.line
      ? await this.prepareLine({ ...target, line: target.line })
      : {
          home: target.home ?? (await this.prepareDisk(ownerKey)).home,
          profile: this.ownerProfile(),
        };
    const { home, profile } = prepared;
    const { gateway, subnet } = await this.ensureNetwork(
      target.networkKey,
      names.network,
      target.line,
    );
    let container = await this.inspect(names.container);
    if (
      target.line &&
      container?.State.Running === false &&
      (await this.resizeLine(ownerKey, entry, container.State.OOMKilled === true))
    )
      return this.ensureRunning(target, entry, deadlineMs, runtime);
    const labels = container?.Config.Labels ?? {};
    const mountedRuntime = labels[RUNTIME_LABEL] ?? null;
    const keptRuntime =
      mountedRuntime === null
        ? null
        : await resolveUnder(this.config.hostPaths.runtimeRoots, mountedRuntime);
    const runtimeGone = mountedRuntime !== null && keptRuntime !== mountedRuntime;
    const runtimeChanged = runtime !== null && mountedRuntime !== runtime;
    const outdated =
      container !== null &&
      (labels[POLICY_LABEL] !== profile.policy || runtimeChanged || runtimeGone);
    const inUse = container?.State.Running === true && entry.activeCalls > 1;
    if (inUse && runtimeGone && runtime !== null)
      throw new UserComputerError(
        "COMPUTER_UNAVAILABLE",
        "电脑里还有上一版程序发起的调用在跑，等它结束后再试",
      );
    if (container && outdated && !inUse) {
      if (container.State.Running) await this.stopComputer(ownerKey, entry);
      await this.command(["container", "rm", "--force", container.Id]);
      container = null;
    }
    if (!container) {
      await this.ensureImage(profile.image);
      const created = await this.command([
        "container",
        "create",
        ...this.createArguments(ownerKey, names, home, runtime ?? keptRuntime, profile),
      ]);
      if (created.exitCode !== 0)
        throw new UserComputerError("COMPUTER_START_FAILED", created.stderr.trim().slice(0, 500));
      container = await this.inspect(names.container);
      if (!container) throw new UserComputerError("COMPUTER_START_FAILED", "创建后找不到电脑");
    }
    if (!container.State.Running) {
      await this.startContainer(
        ownerKey,
        container.Id,
        deadlineMs,
        target.line ? profile.startBytes : null,
      );
      if (target.line) await this.installTrust(ownerKey, entry, container.Id);
    }
    if (target.line) entry.lineContainer = container.Id;
    await this.ensureEgress(
      target.networkKey,
      this.entry(target.networkKey),
      gateway,
      subnet,
      target.line,
    );
    return { containerId: container.Id, gateway };
  }

  private async startContainer(
    ownerKey: string,
    containerId: string,
    deadlineMs: number,
    lineBytes: number | null = null,
  ): Promise<void> {
    await this.admit(ownerKey, deadlineMs, lineBytes);
    const started = await this.command(["container", "start", containerId]);
    if (started.exitCode !== 0)
      throw new UserComputerError("COMPUTER_START_FAILED", started.stderr.trim().slice(0, 500));
    await this.writeState(ownerKey, { lastStartedAt: new Date(this.now()) });
  }

  private async ensureEgress(
    key: string,
    entry: Entry,
    gateway: string,
    subnet: string,
    line: ProjectLine | null,
  ): Promise<void> {
    if (entry.egress && entry.egressHost === gateway) return;
    await entry.egress?.close();
    entry.egress = null;
    const identity = line ? await this.projectEgress(key, entry, line) : null;
    entry.egress = await openComputerEgress(gateway, subnet, this.firewall, identity).catch(
      (cause: unknown) => {
        throw new UserComputerError(
          "COMPUTER_START_FAILED",
          `出口代理没开起来：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      },
    );
    entry.egressHost = gateway;
    if (line || isBrowserKey(key))
      entry.egress.allowlist.open((await this.readState(key))?.project?.sites ?? [ANY_PUBLIC_SITE]);
  }

  private egressAuthority(): Promise<EgressAuthority> {
    this.authority ??= openEgressAuthority(this.config.stateDirectory, this.now()).catch(
      (cause: unknown) => {
        this.authority = null;
        throw cause;
      },
    );
    return this.authority;
  }

  private async installTrust(ownerKey: string, entry: Entry, containerId: string): Promise<void> {
    const installed = await this.command([
      "exec",
      "--user",
      "0",
      containerId,
      "sh",
      "-c",
      INSTALL_TRUST_SCRIPT,
    ]);
    if (installed.exitCode === 0) return;
    await this.stopComputer(ownerKey, entry);
    throw new UserComputerError(
      "COMPUTER_START_FAILED",
      `出口的证书没装进去：${installed.stderr.trim().slice(0, 300)}`,
    );
  }

  reviewEgress(ownerId: string, channel: EgressReviewChannel): (message: unknown) => void {
    return this.reviews.attach(ownerId, channel);
  }

  private trafficFile(key: string) {
    return path.join(this.config.stateDirectory, "computers", key, "traffic.jsonl");
  }

  private async projectEgress(key: string, entry: Entry, line: ProjectLine) {
    const token = (await this.readState(key))?.project?.egressToken;
    if (!token) throw new UserComputerError("COMPUTER_START_FAILED", "项目电脑没有出口凭据");
    entry.traffic ??= await EgressTrafficLog.open(this.trafficFile(key));
    return {
      port: this.projects.network.proxyPort,
      token,
      line,
      authority: (await this.egressAuthority()).authority,
      review: this.reviews.review,
      traffic: entry.traffic,
      github: this.reviews.githubAccess,
      relay: projectRelay({
        line,
        socketPath: this.projects.relaySocket,
        onRequest: () => {
          entry.activeCalls++;
          entry.lastActivityMs = this.now();
          return () => {
            entry.activeCalls--;
            entry.lastActivityMs = this.now();
          };
        },
      }),
    };
  }

  private ownerProfile(): ComputerProfile {
    const { resources } = this.config;
    return {
      image: this.config.image,
      policy: this.policyDigest,
      limits: [
        "--memory",
        String(resources.memoryBytes),
        "--memory-swap",
        String(resources.memoryBytes),
        "--cpus",
        String(resources.cpus),
        "--cpu-shares",
        String(CPU_SHARES_BELOW_SERVICES),
        "--pids-limit",
        String(resources.maxProcesses),
        "--shm-size",
        String(this.sharedMemoryBytes),
        "--init",
      ],
      mounts: [],
      command: ["sleep", "infinity"],
      startBytes: this.config.admission.startBytes,
    };
  }

  private async promisedToLines(running: readonly Inspected[]): Promise<number> {
    let promised = 0;
    for (const container of running) {
      const key = container.Config.Labels?.[LABEL] ?? "";
      if (!isLineKey(key)) continue;
      const used = (await computerMemoryBytes(container.Id)) ?? 0;
      const sized = (await this.readState(key))?.project?.memoryBytes;
      promised += Math.max(0, (sized ?? this.projects.resources.memoryBytes) - used);
    }
    return promised;
  }

  private async runningComputers(): Promise<readonly Inspected[]> {
    return (await this.listComputers()).filter((container) => container.State.Running);
  }

  async roomForMore(input: UserComputerRoomInput): Promise<UserComputerRoomResult> {
    if (!Array.isArray(input.drafts))
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "drafts");
    const runs = new Set(
      input.drafts.map(({ ownerId, draft }) => computerDraftKey(ownerId, draft)),
    );
    const running = await this.runningComputers();
    const usedByBusy = new Map([...runs].map((key) => [key, 0]));
    const usedByIdleBytes: number[] = [];
    for (const container of running) {
      const key = container.Config.Labels?.[LABEL] ?? "";
      if (!key || isLineKey(key)) continue;
      const used = (await computerMemoryBytes(container.Id)) ?? 0;
      if (runs.has(key) || (this.entries.get(key)?.activeCalls ?? 0) > 0) usedByBusy.set(key, used);
      else usedByIdleBytes.push(used);
    }
    return {
      more: computersThatFit({
        availableBytes: await this.availableMemoryBytes(),
        reserveBytes: this.config.admission.reserveBytes,
        promisedToLinesBytes: await this.promisedToLines(running),
        computerLimitBytes: this.config.resources.memoryBytes,
        usedByBusyBytes: [...usedByBusy.values()],
        usedByIdleBytes,
      }),
    };
  }

  private async admit(
    ownerKey: string,
    deadlineMs: number,
    lineBytes: number | null,
  ): Promise<void> {
    const previous = this.admission;
    let release = () => {};
    this.admission = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    try {
      const attempts = Math.ceil(this.config.admission.waitMs / this.config.admission.pollMs);
      for (let attempt = 0; ; attempt++) {
        const started = await this.runningComputers();
        const running = started
          .map((container) => container.Config.Labels?.[LABEL] ?? "")
          .filter((key) => key && key !== ownerKey)
          .filter(
            (key) =>
              !isLineKey(key) ||
              this.now() - this.entry(key).lastActivityMs >= this.projects.keepAfterUseMs,
          )
          .map((key) => {
            const entry = this.entry(key);
            return {
              ownerKey: key,
              activeCalls: entry.activeCalls,
              lastActivityMs: entry.lastActivityMs,
            };
          });
        const decision = decideAdmission({
          availableBytes: await this.availableMemoryBytes(),
          startBytes: lineBytes ?? this.config.admission.startBytes,
          reserveBytes: this.config.admission.reserveBytes,
          promisedBytes: lineBytes === null ? 0 : await this.promisedToLines(started),
          running,
        });
        if (decision.kind === "start") return;
        if (decision.kind === "evict") {
          const victim = this.entry(decision.ownerKey);
          await this.withLock(victim, async () => {
            if (victim.activeCalls === 0) await this.stopComputer(decision.ownerKey, victim);
          });
          continue;
        }
        if (attempt >= attempts || this.now() + this.config.admission.pollMs > deadlineMs)
          throw new UserComputerError("COMPUTER_WAITING_FOR_MEMORY", decision.detail);
        await new Promise((resolve) => setTimeout(resolve, this.config.admission.pollMs));
      }
    } finally {
      release();
    }
  }

  private async stopComputer(ownerKey: string, entry: Entry) {
    const names = computerNames(ownerKey);
    const hook = isLineKey(ownerKey) ? null : this.config.beforeStop;
    if (hook)
      await this.command(
        [
          "exec",
          names.container,
          "timeout",
          "-k",
          String(KILL_AFTER_SECONDS),
          String(hook.timeoutSeconds),
          ...hook.argv,
        ],
        (hook.timeoutSeconds + KILL_AFTER_SECONDS) * 1000 + CLIENT_GRACE_MS,
      ).catch(() => undefined);
    const stopped = await this.command(
      ["container", "stop", "--time", String(this.config.stopGraceSeconds), names.container],
      (this.config.stopGraceSeconds + 30) * 1000,
    );
    if (stopped.exitCode !== 0)
      throw new UserComputerError("COMPUTER_UNAVAILABLE", stopped.stderr.trim().slice(0, 500));
    if (this.config.disk.mode === "loop")
      await returnFreedSpace(
        computerDiskPaths(this.config.stateDirectory, ownerKey).home,
        this.config.commandTimeoutMs,
      ).catch((cause) =>
        process.stderr.write(
          `${JSON.stringify({ component: "user-computers", event: "computer.trim_failed", computer: ownerKey, message: String(cause).slice(0, 300) })}\n`,
        ),
      );
    if (!entry.egress) return;
    const drafts = (await this.listComputers()).some(
      (container) =>
        container.State.Running &&
        (container.Config.Labels?.[LABEL] ?? "").startsWith(`${ownerKey}${DRAFT_KEY_MARK}`),
    );
    if (drafts) return;
    await entry.egress.close();
    entry.egress = null;
    entry.egressHost = null;
  }

  private createArguments(
    ownerKey: string,
    names: { readonly container: string; readonly network: string },
    home: string,
    runtime: string | null,
    profile: ComputerProfile,
  ): string[] {
    return [
      "--name",
      names.container,
      "--label",
      `${LABEL}=${ownerKey}`,
      "--label",
      `${POLICY_LABEL}=${profile.policy}`,
      "--runtime",
      this.config.runtime,
      "--network",
      names.network,
      "--hostname",
      "himawari",
      ...profile.limits,
      "--cap-drop",
      "ALL",
      ...CAPABILITIES.flatMap((capability) => ["--cap-add", capability]),
      "--security-opt",
      "no-new-privileges",
      "--mount",
      `type=bind,source=${home},target=${COMPUTER_HOME}`,
      ...profile.mounts.flatMap((mount) => [
        "--mount",
        `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ",readonly" : ""}`,
      ]),
      ...(runtime
        ? [
            "--label",
            `${RUNTIME_LABEL}=${runtime}`,
            "--mount",
            `type=bind,source=${runtime},target=${COMPUTER_RUNTIME},readonly`,
          ]
        : []),
      "--env",
      `HOME=${COMPUTER_HOME}`,
      "--workdir",
      COMPUTER_HOME,
      this.imageRef(profile.image),
      ...profile.command,
    ];
  }

  private imageRef({ reference, digest }: UserComputerConfig["image"]) {
    return reference === null ? digest : `${reference}@${digest}`;
  }

  private async ensureImage(image: UserComputerConfig["image"]) {
    const present = await this.command([
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      this.imageRef(image),
    ]);
    if (present.exitCode === 0) return;
    if (image.reference === null)
      throw new UserComputerError("COMPUTER_START_FAILED", "本机没有这个镜像，先在服务器上构建");
    const pulled = await this.command(["image", "pull", this.imageRef(image)], 30 * 60 * 1000);
    if (pulled.exitCode !== 0)
      throw new UserComputerError("COMPUTER_START_FAILED", `拉镜像失败：${pulled.stderr.trim()}`);
  }

  private async ensureNetwork(
    ownerKey: string,
    network: string,
    line: ProjectLine | null = null,
  ): Promise<{ readonly gateway: string; readonly subnet: string }> {
    let address = await this.networkAddress(network);
    if (address) return address;
    const create = (chosen: ProjectSubnet | null) =>
      this.command([
        "network",
        "create",
        "--internal",
        "--driver",
        "bridge",
        "--label",
        `${LABEL}=${ownerKey}`,
        ...(chosen ? ["--subnet", chosen.subnet, "--gateway", chosen.gateway] : []),
        network,
      ]);
    let created = line === null ? await create(null) : null;
    if (line)
      for (const chosen of projectSubnets(this.projects.network.pool, ownerKey)) {
        created = await create(chosen);
        if (!/overlaps/iu.test(created.stderr)) break;
      }
    if (!created || (created.exitCode !== 0 && !/already exists/i.test(created.stderr)))
      throw new UserComputerError(
        "COMPUTER_START_FAILED",
        (created?.stderr ?? "没有空闲的网段").trim().slice(0, 500),
      );
    address = await this.networkAddress(network);
    if (!address) throw new UserComputerError("COMPUTER_START_FAILED", "网络没有网关地址");
    return address;
  }

  private async networkAddress(
    network: string,
  ): Promise<{ readonly gateway: string; readonly subnet: string } | null> {
    const result = await this.command(["network", "inspect", "--format", "{{json .}}", network]);
    if (result.exitCode !== 0) return null;
    const parsed = JSON.parse(result.stdout) as {
      Internal?: boolean;
      IPAM?: { Config?: { Gateway?: string; Subnet?: string }[] };
    };
    if (parsed.Internal !== true)
      throw new UserComputerError("COMPUTER_START_FAILED", `${network} 不是内部网络`);
    const found = parsed.IPAM?.Config?.find((entry) => entry.Gateway && entry.Subnet);
    return found?.Gateway && found.Subnet ? { gateway: found.Gateway, subnet: found.Subnet } : null;
  }

  private async inspect(name: string): Promise<Inspected | null> {
    const result = await this.command(["container", "inspect", "--format", "{{json .}}", name]);
    if (result.exitCode !== 0) return null;
    return JSON.parse(result.stdout) as Inspected;
  }

  private async listComputers(): Promise<readonly Inspected[]> {
    const listed = await this.command([
      "container",
      "ls",
      "--all",
      "--quiet",
      "--no-trunc",
      "--filter",
      `label=${LABEL}`,
    ]);
    if (listed.exitCode !== 0)
      throw new UserComputerError("COMPUTER_UNAVAILABLE", listed.stderr.trim().slice(0, 500));
    const ids = listed.stdout.split("\n").filter(Boolean);
    const found = await Promise.all(ids.map((id) => this.inspect(id)));
    return found.filter((item): item is Inspected => item !== null);
  }

  private host(executable: string, args: readonly string[]) {
    return new Promise<void>((resolve, reject) => {
      execFile(
        executable,
        [...args],
        { timeout: 30 * 60 * 1000, maxBuffer: 1024 * 1024 },
        (error, _stdout, stderr) => {
          if (error) reject(new Error(String(stderr).trim().slice(0, 500) || error.message));
          else resolve();
        },
      );
    });
  }

  private async command(args: readonly string[], timeoutMs = this.config.commandTimeoutMs) {
    try {
      return await this.docker(args, { timeoutMs, maxOutputBytes: 4 * 1024 * 1024 });
    } catch (cause) {
      throw new UserComputerError(
        "COMPUTER_UNAVAILABLE",
        `docker ${args[0] ?? ""} ${args[1] ?? ""}：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  private async run(
    containerId: string,
    proxyUrl: string,
    input: UserComputerExecInput,
    request: { readonly deadlineMs: number; readonly keptId: string | null },
  ): Promise<UserComputerExecResult> {
    const seconds = Math.floor((request.deadlineMs - this.now()) / 1000);
    if (seconds < 1) throw new UserComputerError("COMPUTER_DEADLINE_PASSED");
    const outputBytes = input.maxOutputBytes;
    const { keptId } = request;
    const execId = keptId ?? randomUUID();
    const collected = await this.collect({
      containerId,
      execId,
      cwd: input.cwd ?? COMPUTER_HOME,
      environment: {
        ...(input.env ?? {}),
        [EXEC_ID_VARIABLE]: execId,
        HOME: COMPUTER_HOME,
        HTTP_PROXY: proxyUrl,
        HTTPS_PROXY: proxyUrl,
        http_proxy: proxyUrl,
        https_proxy: proxyUrl,
        ...DIRECT_ENVIRONMENT,
        ...(input.project ? LINE_ENVIRONMENT : {}),
      },
      argv: keptId
        ? startKeptCommand({
            id: keptId,
            argv: input.argv,
            seconds,
            killAfter: KILL_AFTER_SECONDS,
            outputBytes,
          })
        : ["timeout", "-k", String(KILL_AFTER_SECONDS), String(seconds), ...input.argv],
      ...(input.stdin ? { stdin: input.stdin } : {}),
      outputBytes: keptId ? keptOutputLimit(outputBytes) : outputBytes,
      timeoutMs: (seconds + KILL_AFTER_SECONDS) * 1000 + CLIENT_GRACE_MS,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!keptId) return collected;
    const outcome = readKeptCommand(collected, outputBytes);
    if (outcome.state === "done") return outcome.result;
    return this.collectKept(
      containerId,
      keptId,
      outputBytes,
      request.deadlineMs,
      input.signal,
      new TextDecoder().decode(collected.stderr).trim().slice(0, 500),
    );
  }

  private async collectKept(
    containerId: string,
    id: string,
    outputBytes: number,
    deadlineMs: number,
    signal: AbortSignal | undefined,
    startFailure?: string,
  ): Promise<UserComputerExecResult> {
    const outcome = readKeptCommand(
      await this.collect({
        containerId,
        execId: id,
        cwd: null,
        environment: {},
        argv: attachKeptCommand(id),
        outputBytes: keptOutputLimit(outputBytes),
        timeoutMs:
          Math.max(deadlineMs - this.now(), 0) + KILL_AFTER_SECONDS * 1000 + CLIENT_GRACE_MS,
        ...(signal ? { signal } : {}),
      }),
      outputBytes,
    );
    if (outcome.state === "done") return outcome.result;
    if (outcome.state === "missing" && startFailure !== undefined)
      throw new UserComputerError("COMPUTER_UNAVAILABLE", startFailure);
    if (outcome.state === "lost" && startFailure !== undefined)
      return {
        exitCode: KILLED_EXIT_CODE,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
        truncated: false,
      };
    throw computerCommandUnknown();
  }

  private collect(input: {
    readonly containerId: string;
    readonly execId: string;
    readonly cwd: string | null;
    readonly environment: Readonly<Record<string, string>>;
    readonly argv: readonly string[];
    readonly stdin?: Uint8Array;
    readonly outputBytes: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
  }): Promise<UserComputerExecResult> {
    const { containerId, execId, environment } = input;
    const args = [
      ...(this.config.docker.host ? ["--host", this.config.docker.host] : []),
      "exec",
      "--interactive",
      ...(input.cwd === null ? [] : ["--workdir", input.cwd]),
      ...Object.keys(environment)
        .sort()
        .flatMap((name) => ["--env", name]),
      containerId,
      ...input.argv,
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(this.config.docker.executable, args, {
        env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ...environment },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const limit = input.outputBytes;
      const streams = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      const sizes = { stdout: 0, stderr: 0 };
      let truncated = false;
      const collect = (name: "stdout" | "stderr") => (chunk: Buffer) => {
        const room = limit - sizes[name];
        if (chunk.length > room) truncated = true;
        if (room <= 0) return;
        const kept = chunk.subarray(0, room);
        streams[name].push(kept);
        sizes[name] += kept.length;
      };
      child.stdout.on("data", collect("stdout"));
      child.stderr.on("data", collect("stderr"));
      child.stdin.on("error", () => undefined);
      child.stdin.end(input.stdin ? Buffer.from(input.stdin) : undefined);
      let stopped: "deadline" | "cancelled" | null = null;
      let stopping: Promise<void> = Promise.resolve();
      const stop = (reason: "deadline" | "cancelled") => {
        if (stopped) return;
        stopped = reason;
        stopping = this.stopExec(containerId, execId).finally(() => child.kill("SIGKILL"));
      };
      const cancel = () => stop("cancelled");
      input.signal?.addEventListener("abort", cancel, { once: true });
      if (input.signal?.aborted) cancel();
      const timer = setTimeout(() => stop("deadline"), input.timeoutMs);
      const settle = () => {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", cancel);
      };
      child.on("error", (error) => {
        settle();
        reject(new UserComputerError("COMPUTER_UNAVAILABLE", error.message));
      });
      child.on("close", async (code) => {
        settle();
        await stopping;
        if (stopped === "cancelled") {
          reject(new UserComputerError("COMPUTER_CANCELLED"));
          return;
        }
        if (stopped || code === null) {
          reject(new UserComputerError("COMPUTER_UNAVAILABLE", "命令没有按时结束，结果未知"));
          return;
        }
        resolve({
          exitCode: code,
          stdout: new Uint8Array(Buffer.concat(streams.stdout)),
          stderr: new Uint8Array(Buffer.concat(streams.stderr)),
          truncated,
        });
      });
    });
  }

  private async stopExec(containerId: string, execId: string) {
    await this.command(["exec", containerId, "sh", "-c", STOP_EXEC_SCRIPT, execId], 15_000).catch(
      () => undefined,
    );
  }

  private stateFile(ownerKey: string) {
    return path.join(this.config.stateDirectory, "computers", ownerKey, "state.json");
  }

  private async readState(ownerKey: string): Promise<ComputerState | null> {
    try {
      return JSON.parse(await readFile(this.stateFile(ownerKey), "utf8")) as ComputerState;
    } catch {
      return null;
    }
  }

  private async writeState(
    ownerKey: string,
    change: {
      readonly lastStartedAt?: Date;
      readonly lastActivityAt?: Date;
      readonly seededFrom?: string;
      readonly seededAt?: Date;
      readonly project?: ProjectState;
    },
  ) {
    const current = await this.readState(ownerKey);
    const next: ComputerState = {
      ownerKey,
      lastStartedAt: change.lastStartedAt?.toISOString() ?? current?.lastStartedAt ?? null,
      lastActivityAt: change.lastActivityAt?.toISOString() ?? current?.lastActivityAt ?? null,
      seededFrom: change.seededFrom ?? current?.seededFrom ?? null,
      seededAt: change.seededAt?.toISOString() ?? current?.seededAt ?? null,
      ...(change.project || current?.project
        ? { project: change.project ?? (current?.project as ProjectState) }
        : {}),
    };
    const file = this.stateFile(ownerKey);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  }
}
