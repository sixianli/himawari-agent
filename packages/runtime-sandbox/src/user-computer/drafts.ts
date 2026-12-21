import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lchown,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { REJECTED_PATH_COMPONENT_PREFIX } from "@himawari-agent/execution-contracts";
import type {
  UserComputerDraftApplyResult,
  UserComputerDraftChange,
  UserComputerDraftFile,
  UserComputerDraftHold,
  UserComputerDraftReport,
  UserComputerDraftSettleResult,
} from "./types.ts";

const run = promisify(execFile);

export interface DraftPaths {
  readonly root: string;
  readonly upper: string;
  readonly work: string;
  readonly view: string;
  readonly state: string;
}

export function draftKey(draft: string): string {
  return createHash("sha256").update(`himawari-draft:${draft}`).digest("hex").slice(0, 16);
}

export function draftStoreRoot(stateDirectory: string, ownerKey: string): string {
  return path.join(stateDirectory, "computers", ownerKey, "drafts");
}

export function draftPaths(stateDirectory: string, ownerKey: string, key: string): DraftPaths {
  const root = path.join(draftStoreRoot(stateDirectory, ownerKey), key);
  return {
    root,
    upper: path.join(root, "upper"),
    work: path.join(root, "work"),
    view: path.join(stateDirectory, "computers", ownerKey, "views", key),
    state: path.join(root, "state.json"),
  };
}

async function mountedOver(directory: string): Promise<boolean> {
  const [self, parent] = await Promise.all([
    stat(directory).catch(() => null),
    stat(path.dirname(directory)).catch(() => null),
  ]);
  return self !== null && parent !== null && self.dev !== parent.dev;
}

export async function prepareDraftStore(input: {
  readonly stateDirectory: string;
  readonly ownerKey: string;
  readonly mode: "loop" | "directory";
  readonly sizeBytes: number;
  readonly timeoutMs: number;
}): Promise<string> {
  const store = draftStoreRoot(input.stateDirectory, input.ownerKey);
  await mkdir(store, { recursive: true, mode: 0o700 });
  if (input.mode === "directory" || (await mountedOver(store))) return store;
  const image = path.join(path.dirname(store), "drafts.img");
  if (!(await stat(image).catch(() => null))) {
    const partial = `${image}.partial`;
    const handle = await open(partial, "w", 0o600);
    try {
      await handle.truncate(input.sizeBytes);
    } finally {
      await handle.close();
    }
    await run("mkfs.ext4", ["-q", "-F", "-m", "0", partial], { timeout: input.timeoutMs });
    await run("mv", ["-T", partial, image], { timeout: input.timeoutMs });
  }
  await run("mount", ["-o", "loop,nosuid,nodev", image, store], { timeout: input.timeoutMs });
  return store;
}

export async function prepareDraftLayers(paths: DraftPaths, openedAt: string): Promise<void> {
  await mkdir(paths.upper, { recursive: true, mode: 0o755 });
  await mkdir(paths.work, { recursive: true, mode: 0o700 });
  await mkdir(paths.view, { recursive: true, mode: 0o755 });
  if (!(await stat(paths.state).catch(() => null))) {
    await writeFile(openedMarker(paths), "", { mode: 0o600 });
    await writeState(paths, { openedAt, files: {}, settled: {} });
  }
}

export async function mountDraft(input: {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly openedAt: string;
  readonly timeoutMs: number;
}): Promise<void> {
  const { paths } = input;
  if (await mountedOver(paths.view)) return;
  await prepareDraftLayers(paths, input.openedAt);
  await run(
    "mount",
    [
      "-t",
      "overlay",
      "overlay",
      "-o",
      `lowerdir=${input.lower},upperdir=${paths.upper},workdir=${paths.work},redirect_dir=off,index=off,metacopy=off`,
      paths.view,
    ],
    { timeout: input.timeoutMs },
  );
}

export async function retireDraftView(paths: DraftPaths, timeoutMs: number): Promise<void> {
  if (await mountedOver(paths.view)) await run("umount", [paths.view], { timeout: timeoutMs });
  await rm(paths.view, { recursive: true, force: true });
}

export async function removeDraft(paths: DraftPaths, timeoutMs: number): Promise<void> {
  await retireDraftView(paths, timeoutMs);
  await rm(paths.root, { recursive: true, force: true });
}

function openedMarker(paths: DraftPaths): string {
  return path.join(paths.root, "opened");
}

export async function releaseDraftStore(input: {
  readonly stateDirectory: string;
  readonly ownerKey: string;
  readonly timeoutMs: number;
}): Promise<void> {
  const store = draftStoreRoot(input.stateDirectory, input.ownerKey);
  if (await mountedOver(store)) await run("umount", [store], { timeout: input.timeoutMs });
}

export async function draftExists(paths: DraftPaths): Promise<boolean> {
  return (await stat(paths.state).catch(() => null)) !== null;
}

interface CommittedFile {
  readonly signature: string;
  readonly sha256: string | null;
}

interface PendingChange {
  readonly kind: "modified" | "deleted";
  readonly lowerSignature: string;
  readonly upperSignature: string | null;
  readonly sha256Before: string | null;
  readonly sha256After: string | null;
}

interface DraftState {
  readonly openedAt: string;
  readonly files: Record<string, CommittedFile>;
  readonly settled: Record<string, UserComputerDraftSettleResult>;
  readonly held?: Record<string, true>;
  readonly pending?: Record<string, PendingChange>;
  readonly retired?: true;
}

async function readState(paths: DraftPaths): Promise<DraftState | null> {
  const text = await readFile(paths.state, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : (JSON.parse(text) as DraftState);
}

async function writeState(paths: DraftPaths, state: DraftState): Promise<void> {
  const temporary = `${paths.state}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
  await rename(temporary, paths.state);
}

function signature(info: BigIntStats): string {
  return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.mode}`;
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function hashUnder(file: string, info: BigIntStats, limit: number) {
  if (info.isSymbolicLink())
    return createHash("sha256")
      .update(`symlink:${await readlink(file)}`)
      .digest("hex");
  return info.isFile() && info.size <= BigInt(limit) ? hashFile(file) : null;
}

async function names(directory: string): Promise<Set<string>> {
  return new Set(await readdir(directory).catch(() => [] as string[]));
}

async function entry(file: string): Promise<BigIntStats | null> {
  return lstat(file, { bigint: true }).catch(() => null);
}

const WHITEOUT_DEVICE = 0n;

function isWhiteout(info: BigIntStats): boolean {
  return info.isCharacterDevice() && info.rdev === WHITEOUT_DEVICE;
}

export async function settleDraft(input: {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly settleId: string;
  readonly report: UserComputerDraftReport;
  readonly hold?: UserComputerDraftHold;
  readonly pendingUntil?: string;
}): Promise<UserComputerDraftSettleResult> {
  const { lower, paths, report } = input;
  const state = await readState(paths);
  if (!state) return { changes: [], truncated: false, pendingUntil: null };
  const previous = state.settled[input.settleId];
  if (previous) return previous;
  const opened = (await lstat(openedMarker(paths), { bigint: true })).ctimeNs;
  const changedSinceOpened = (info: BigIntStats) => info.ctimeNs > opened;
  const files: Record<string, CommittedFile> = { ...state.files };
  const held: Record<string, true> = { ...state.held };
  const pending: Record<string, PendingChange> = { ...state.pending };
  const changes: UserComputerDraftChange[] = [];
  let truncated = false;
  const skip = new Set(report.skipNames);
  const prefix = report.scope === "" ? "" : `${report.scope}/`;
  const holdModify = new Set((input.hold?.modify ?? []).map((file) => `${prefix}${file}`));
  const holdRemove = new Set((input.hold?.remove ?? []).map((file) => `${prefix}${file}`));
  const reported = (relative: string): string | null => {
    if (prefix !== "" && !relative.startsWith(prefix)) return null;
    const inside = relative.slice(prefix.length);
    if (
      inside === "" ||
      inside.split("/").some((part) => skip.has(part)) ||
      relative.split("/").some((part) => part.startsWith(REJECTED_PATH_COMPONENT_PREFIX))
    )
      return null;
    return inside;
  };
  const note = (change: UserComputerDraftChange) => {
    if (changes.length >= report.limit) truncated = true;
    else changes.push(change);
  };

  const removeLower = async (relative: string): Promise<void> => {
    const target = path.join(lower, relative);
    const info = await entry(target);
    if (!info) return;
    if (info.isDirectory()) {
      for (const name of await readdir(target)) await removeLower(path.posix.join(relative, name));
      if ((await readdir(target)).length === 0) await rmdir(target);
      return;
    }
    if (held[relative]) return;
    const shown = reported(relative);
    const committed = files[relative];
    const before =
      shown !== null || committed ? await hashUnder(target, info, report.hashLimitBytes) : null;
    if (committed ? before !== committed.sha256 : changedSinceOpened(info)) {
      held[relative] = true;
      if (shown !== null)
        note({
          path: shown,
          kind: "deleted",
          sha256Before: before,
          sha256After: null,
          sizeBytes: Number(info.size),
          conflict: true,
          pending: false,
        });
      return;
    }
    if (holdRemove.has(relative)) {
      const lowerSignature = signature(info);
      if (
        pending[relative]?.kind === "deleted" &&
        pending[relative].lowerSignature === lowerSignature
      )
        return;
      pending[relative] = {
        kind: "deleted",
        lowerSignature,
        upperSignature: null,
        sha256Before: before,
        sha256After: null,
      };
      if (shown !== null)
        note({
          path: shown,
          kind: "deleted",
          sha256Before: before,
          sha256After: null,
          sizeBytes: Number(info.size),
          conflict: false,
          pending: true,
        });
      return;
    }
    await rm(target, { force: true });
    delete files[relative];
    if (shown !== null)
      note({
        path: shown,
        kind: "deleted",
        sha256Before: before,
        sha256After: null,
        sizeBytes: Number(info.size),
        conflict: false,
        pending: false,
      });
  };

  const copyMetadata = async (from: BigIntStats, target: string, link: boolean) => {
    await lchown(target, Number(from.uid), Number(from.gid));
    if (!link) {
      await chmod(target, Number(from.mode) & 0o7777);
      await utimes(target, Number(from.atimeMs) / 1000, Number(from.mtimeMs) / 1000);
    }
  };

  const syncFile = async (relative: string, upperInfo: BigIntStats): Promise<void> => {
    const viewed = path.join(paths.view, relative);
    const target = path.join(lower, relative);
    if (held[relative]) return;
    const shown = reported(relative);
    const committed = files[relative];
    const mark = signature(upperInfo);
    if (committed?.signature === mark) return;
    const current = await entry(viewed);
    if (!current || current.isDirectory()) return;
    const existing = await entry(target);
    const after = await hashUnder(viewed, current, report.hashLimitBytes);
    let before: string | null = null;
    if (existing && !existing.isDirectory()) {
      before = await hashUnder(target, existing, report.hashLimitBytes);
      if (committed ? before !== committed.sha256 : changedSinceOpened(existing)) {
        held[relative] = true;
        if (shown !== null)
          note({
            path: shown,
            kind: "modified",
            sha256Before: before,
            sha256After: after,
            sizeBytes: Number(current.size),
            conflict: true,
            pending: false,
          });
        return;
      }
      if (
        after !== null &&
        before === after &&
        existing.isSymbolicLink() === current.isSymbolicLink()
      ) {
        files[relative] = { signature: mark, sha256: after };
        delete pending[relative];
        return;
      }
      if (holdModify.has(relative)) {
        if (pending[relative]?.upperSignature === mark) return;
        pending[relative] = {
          kind: "modified",
          lowerSignature: signature(existing),
          upperSignature: mark,
          sha256Before: before,
          sha256After: after,
        };
        if (shown !== null)
          note({
            path: shown,
            kind: "modified",
            sha256Before: before,
            sha256After: after,
            sizeBytes: Number(current.size),
            conflict: false,
            pending: true,
          });
        return;
      }
    }
    if (existing?.isDirectory()) await removeLower(relative);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = path.join(path.dirname(target), `.himawari-draft-${randomUUID()}`);
    if (current.isSymbolicLink()) {
      await symlink(await readlink(viewed), temporary);
      await copyMetadata(current, temporary, true);
    } else {
      await copyFile(viewed, temporary);
      await copyMetadata(current, temporary, false);
    }
    await rename(temporary, target);
    files[relative] = { signature: mark, sha256: after };
    if (shown !== null)
      note({
        path: shown,
        kind: existing && !existing.isDirectory() ? "modified" : "created",
        sha256Before: before,
        sha256After: after,
        sizeBytes: Number(current.size),
        conflict: false,
        pending: false,
      });
  };

  const walk = async (relative: string): Promise<void> => {
    const upperDirectory = path.join(paths.upper, relative);
    const viewDirectory = path.join(paths.view, relative);
    const lowerDirectory = path.join(lower, relative);
    const viewInfo = await entry(viewDirectory);
    if (!viewInfo?.isDirectory()) return;
    const lowerInfo = await entry(lowerDirectory);
    if (lowerInfo && !lowerInfo.isDirectory()) await removeLower(relative);
    if (!lowerInfo?.isDirectory()) await mkdir(lowerDirectory, { recursive: true });
    const seen = await names(viewDirectory);
    for (const name of await names(lowerDirectory))
      if (!seen.has(name) && !name.startsWith(".himawari-draft-"))
        await removeLower(path.posix.join(relative, name));
    for (const name of await names(upperDirectory)) {
      const child = path.posix.join(relative, name);
      const info = await entry(path.join(paths.upper, child));
      if (!info || isWhiteout(info)) continue;
      if (info.isDirectory()) await walk(child);
      else if (info.isFile() || info.isSymbolicLink()) await syncFile(child, info);
    }
    if (relative !== "") {
      await lchown(lowerDirectory, Number(viewInfo.uid), Number(viewInfo.gid));
      await chmod(lowerDirectory, Number(viewInfo.mode) & 0o7777);
    }
  };

  await walk("");
  const result: UserComputerDraftSettleResult = {
    changes,
    truncated,
    pendingUntil: changes.some((change) => change.pending) ? (input.pendingUntil ?? null) : null,
  };
  await writeState(paths, {
    ...state,
    files,
    held,
    pending,
    settled: { ...state.settled, [input.settleId]: result },
  });
  return result;
}

export async function hasPendingChanges(paths: DraftPaths): Promise<boolean> {
  return Object.keys((await readState(paths))?.pending ?? {}).length > 0;
}

export async function retireDraft(paths: DraftPaths, timeoutMs: number): Promise<void> {
  const state = await readState(paths);
  if (state) await writeState(paths, { ...state, retired: true });
  await retireDraftView(paths, timeoutMs);
}

function pendingPath(scope: string, file: string): string {
  const relative = scope === "" ? file : `${scope}/${file}`;
  const parts = relative.split("/");
  if (
    relative === "" ||
    relative.startsWith("/") ||
    relative.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  )
    throw new Error("DRAFT_PATH_INVALID");
  return relative;
}

async function settlePending(
  paths: DraftPaths,
  state: DraftState,
  relative: string,
  timeoutMs: number,
): Promise<void> {
  const pending = { ...state.pending };
  delete pending[relative];
  if (state.retired && Object.keys(pending).length === 0) {
    await removeDraft(paths, timeoutMs);
    return;
  }
  await writeState(paths, { ...state, pending });
}

export async function applyPendingChange(input: {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly hashLimitBytes: number;
  readonly timeoutMs: number;
}): Promise<UserComputerDraftApplyResult> {
  const { lower, paths } = input;
  const relative = pendingPath(input.scope, input.path);
  const state = await readState(paths);
  const change = state?.pending?.[relative];
  if (!state || !change) return { outcome: "gone", sha256Current: null };
  const target = path.join(lower, relative);
  const current = await entry(target);
  if (!current || current.isDirectory()) return { outcome: "changed", sha256Current: null };
  if (signature(current) !== change.lowerSignature) {
    const sha256Current = await hashUnder(target, current, input.hashLimitBytes);
    await writeState(paths, {
      ...state,
      pending: {
        ...state.pending,
        [relative]: { ...change, lowerSignature: signature(current), sha256Before: sha256Current },
      },
    });
    return { outcome: "changed", sha256Current };
  }
  if (change.kind === "deleted") {
    await rm(target, { force: true });
    const files = { ...state.files };
    delete files[relative];
    await settlePending(paths, { ...state, files }, relative, input.timeoutMs);
    return { outcome: "applied", sha256Current: null };
  }
  const source = path.join(paths.upper, relative);
  const proposed = await entry(source);
  if (!proposed || proposed.isDirectory() || signature(proposed) !== change.upperSignature)
    return { outcome: "gone", sha256Current: change.sha256Before };
  const temporary = path.join(path.dirname(target), `.himawari-draft-${randomUUID()}`);
  if (proposed.isSymbolicLink()) {
    await symlink(await readlink(source), temporary);
    await lchown(temporary, Number(proposed.uid), Number(proposed.gid));
  } else {
    await copyFile(source, temporary);
    await lchown(temporary, Number(proposed.uid), Number(proposed.gid));
    await chmod(temporary, Number(proposed.mode) & 0o7777);
    await utimes(temporary, Number(proposed.atimeMs) / 1000, Number(proposed.mtimeMs) / 1000);
  }
  await rename(temporary, target);
  const files = {
    ...state.files,
    [relative]: { signature: change.upperSignature, sha256: change.sha256After },
  };
  await settlePending(paths, { ...state, files }, relative, input.timeoutMs);
  return { outcome: "applied", sha256Current: change.sha256After };
}

export async function dropPendingChange(input: {
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly timeoutMs: number;
}): Promise<boolean> {
  const relative = pendingPath(input.scope, input.path);
  const state = await readState(input.paths);
  if (!state?.pending?.[relative]) return false;
  await settlePending(input.paths, state, relative, input.timeoutMs);
  return true;
}

export async function readPendingFile(input: {
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly maxBytes: number;
}): Promise<UserComputerDraftFile> {
  const relative = pendingPath(input.scope, input.path);
  const change = (await readState(input.paths))?.pending?.[relative];
  if (!change || change.kind !== "modified") return { content: null, truncated: false };
  const source = path.join(input.paths.upper, relative);
  const info = await entry(source);
  if (!info?.isFile()) return { content: null, truncated: false };
  const handle = await open(source, "r");
  try {
    const length = Math.min(Number(info.size), input.maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return { content: buffer.toString("base64"), truncated: Number(info.size) > input.maxBytes };
  } finally {
    await handle.close();
  }
}
