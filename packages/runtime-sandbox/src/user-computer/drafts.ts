import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  lchown,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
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
  UserComputerDraftNews,
  UserComputerDraftNewsInput,
  UserComputerDraftReport,
  UserComputerDraftSettleResult,
  UserComputerTrialDraftChange,
  UserComputerTrialDraftChanges,
} from "./types.ts";
import { UNSAVED_COPIES_DIRECTORY } from "./types.ts";

const run = promisify(execFile);

const COPY_IN_PROGRESS_PREFIX = ".himawari-draft-";

const realFileQueues = new Map<string, Promise<unknown>>();

async function inRealFileQueue<T>(paths: DraftPaths, task: () => Promise<T>): Promise<T> {
  const owner = path.dirname(paths.root);
  const turn = (realFileQueues.get(owner) ?? Promise.resolve()).then(task);
  const finished = turn.catch(() => undefined);
  realFileQueues.set(owner, finished);
  try {
    return await turn;
  } finally {
    if (realFileQueues.get(owner) === finished) realFileQueues.delete(owner);
  }
}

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
  await inRealFileQueue(paths, () => prepareDraftLayers(paths, input.openedAt));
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
  await inRealFileQueue(paths, () => rm(paths.state, { force: true }));
  await removeDraftLayers(paths, timeoutMs);
}

async function removeDraftLayers(paths: DraftPaths, timeoutMs: number): Promise<void> {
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

interface DraftedFile {
  readonly signature: string | null;
  readonly sha256: string | null;
  readonly real?: string | null;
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
  readonly files: Record<string, DraftedFile>;
  readonly settled: Record<string, UserComputerDraftSettleResult>;
  readonly behind?: Record<string, string>;
  readonly news?: Record<string, string>;
  readonly refused?: Record<string, string | null>;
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

const ABSENT: DraftedFile = Object.freeze({ signature: null, sha256: null, real: null });

async function versionOf(file: string): Promise<string | null> {
  const info = await entry(file);
  return info && !info.isDirectory() ? signature(info) : null;
}

async function wearMetadata(from: BigIntStats, target: string): Promise<void> {
  await lchown(target, Number(from.uid), Number(from.gid));
  if (from.isSymbolicLink()) return;
  await chmod(target, Number(from.mode) & 0o7777);
  if (!from.isDirectory())
    await utimes(target, Number(from.atimeMs) / 1000, Number(from.mtimeMs) / 1000);
}

async function placeCopy(
  source: string,
  info: BigIntStats,
  target: string,
  stillWanted: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(path.dirname(target), `${COPY_IN_PROGRESS_PREFIX}${randomUUID()}`);
  try {
    if (info.isSymbolicLink()) await symlink(await readlink(source), temporary);
    else await copyFile(source, temporary);
    await wearMetadata(info, temporary);
    if (!(await stillWanted())) return false;
    await rename(temporary, target);
    return true;
  } finally {
    await rm(temporary, { force: true });
  }
}

interface OpenDraft {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly files: Record<string, DraftedFile>;
  readonly behind: Record<string, string>;
  readonly news: Record<string, string>;
  readonly refused: Record<string, string | null>;
  readonly pending: Record<string, PendingChange>;
}

function openDraftState(lower: string, paths: DraftPaths, state: DraftState): OpenDraft {
  return {
    lower,
    paths,
    files: { ...state.files },
    behind: { ...state.behind },
    news: { ...state.news },
    refused: { ...state.refused },
    pending: { ...state.pending },
  };
}

function draftRecord({ files, behind, news, refused, pending }: OpenDraft) {
  return { files, behind, news, refused, pending };
}

async function draftedVersion(
  { paths }: OpenDraft,
  relative: string,
): Promise<string | null | undefined> {
  const info = await entry(path.join(paths.upper, relative));
  if (!info) return undefined;
  return isWhiteout(info) || info.isDirectory() ? null : signature(info);
}

async function hasUnsavedChange(draft: OpenDraft, relative: string): Promise<boolean> {
  const drafted = await draftedVersion(draft, relative);
  return drafted !== undefined && draft.files[relative]?.signature !== drafted;
}

async function takeLatest(draft: OpenDraft, relative: string): Promise<void> {
  const target = path.join(draft.lower, relative);
  const viewed = path.join(draft.paths.view, relative);
  const [real, shown] = await Promise.all([entry(target), entry(viewed)]);
  delete draft.refused[relative];
  delete draft.behind[relative];
  if (real?.isDirectory()) {
    if (shown && !shown.isDirectory()) await rm(viewed, { force: true });
    await mkdir(viewed, { recursive: true });
    await wearMetadata(real, viewed);
    delete draft.files[relative];
    for (const name of await readdir(target))
      if (!name.startsWith(COPY_IN_PROGRESS_PREFIX))
        await takeLatest(draft, path.posix.join(relative, name));
    return;
  }
  if (!real) {
    if (shown && !shown.isDirectory()) await rm(viewed, { force: true });
  } else if (
    !shown ||
    (await draftedVersion(draft, relative)) !== undefined ||
    signature(shown) !== signature(real)
  ) {
    if (shown?.isDirectory()) await rm(viewed, { recursive: true, force: true });
    await placeCopy(target, real, viewed);
  }
  draft.files[relative] = {
    signature: (await draftedVersion(draft, relative)) ?? null,
    sha256: null,
    real: real ? signature(real) : null,
  };
}

async function setAside({ paths }: OpenDraft, relative: string): Promise<void> {
  const viewed = path.join(paths.view, relative);
  const info = await entry(viewed);
  if (!info) return;
  const kept = path.join(paths.view, UNSAVED_COPIES_DIRECTORY, relative);
  await rm(kept, { recursive: true, force: true });
  await mkdir(path.dirname(kept), { recursive: true });
  if (info.isDirectory()) {
    await cp(viewed, kept, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    await rm(viewed, { recursive: true, force: true });
  } else await rename(viewed, kept);
}

async function announce(paths: DraftPaths, changed: readonly string[]): Promise<void> {
  if (changed.length === 0) return;
  const store = path.dirname(paths.root);
  for (const key of await names(store)) {
    if (key === path.basename(paths.root)) continue;
    const other = { ...paths, state: path.join(store, key, path.basename(paths.state)) };
    const [state, touched] = await Promise.all([
      readState(other).catch(() => null),
      stat(other.state).catch(() => null),
    ]);
    if (!state || !touched || state.retired) continue;
    const behind = { ...state.behind };
    for (const relative of changed) behind[relative] = randomUUID();
    await writeState(other, { ...state, behind });
    await utimes(other.state, touched.atime, touched.mtime);
  }
}

type ReportedPaths = Pick<UserComputerDraftReport, "scope" | "skipNames">;

function scopePrefix({ scope }: ReportedPaths): string {
  return scope === "" ? "" : `${scope}/`;
}

function managedByPrograms({ skipNames }: ReportedPaths): (relative: string) => boolean {
  const skip = new Set(skipNames);
  return (relative) =>
    relative
      .split("/")
      .some((part) => skip.has(part) || part.startsWith(REJECTED_PATH_COMPONENT_PREFIX));
}

function shownPath(report: ReportedPaths): (relative: string) => string {
  const prefix = scopePrefix(report);
  return (relative) =>
    relative.startsWith(prefix) ? relative.slice(prefix.length) : `~/${relative}`;
}

export async function refreshDraft(input: {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly timeoutMs: number;
  readonly othersRunning: boolean;
  readonly heard?: readonly string[];
}): Promise<void> {
  if (input.othersRunning) return;
  const { lower, paths } = input;
  const heard = new Set(input.heard);
  await inRealFileQueue(paths, async () => {
    const state = await readState(paths);
    if (!state) return;
    const draft = openDraftState(lower, paths, state);
    for (const [relative, id] of Object.entries(draft.news))
      if (heard.has(id) && !(await hasUnsavedChange(draft, relative))) delete draft.news[relative];
    const outdated = Object.keys(draft.behind);
    const refused = Object.entries(draft.refused);
    if (outdated.length + refused.length > 0) {
      if (await mountedOver(paths.view))
        await run("mount", ["-o", "remount", paths.view], { timeout: input.timeoutMs });
      for (const [relative, version] of refused) {
        if (((await draftedVersion(draft, relative)) ?? null) !== version) continue;
        await setAside(draft, relative);
        await takeLatest(draft, relative);
        draft.news[relative] = randomUUID();
      }
      for (const relative of outdated) {
        if (!draft.behind[relative] || draft.pending[relative]) continue;
        if (await hasUnsavedChange(draft, relative)) continue;
        await takeLatest(draft, relative);
        draft.news[relative] = randomUUID();
      }
    }
    const next = { ...state, ...draftRecord(draft) };
    if (JSON.stringify(next) !== JSON.stringify(state)) await writeState(paths, next);
  });
}

export async function draftNews(input: {
  readonly paths: DraftPaths;
  readonly othersRunning: boolean;
  readonly report: UserComputerDraftNewsInput["report"];
  readonly heard: readonly string[];
}): Promise<UserComputerDraftNews> {
  const { paths, report } = input;
  const heard = new Set(input.heard);
  const managed = managedByPrograms(report);
  const shown = shownPath(report);
  const unheard = (items: Readonly<Record<string, string>> | undefined) =>
    Object.entries(items ?? {})
      .filter(([relative, id]) => !heard.has(id) && !managed(relative))
      .slice(0, report.limit)
      .map(([relative, id]) => ({ path: shown(relative), id }));
  const state = await inRealFileQueue(paths, () => readState(paths));
  return {
    latest: unheard(state?.news),
    waiting: input.othersRunning ? unheard(state?.behind) : [],
  };
}

interface DraftSettlement {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly settleId: string;
  readonly report: UserComputerDraftReport;
  readonly hold?: UserComputerDraftHold;
  readonly pendingUntil?: string;
  readonly othersRunning?: boolean;
}

export async function settleDraft(input: DraftSettlement): Promise<UserComputerDraftSettleResult> {
  return inRealFileQueue(input.paths, () => settle(input));
}

async function settle(input: DraftSettlement): Promise<UserComputerDraftSettleResult> {
  const { lower, paths, report } = input;
  const state = await readState(paths);
  if (!state) return { changes: [], truncated: false, pendingUntil: null };
  const previous = state.settled[input.settleId];
  if (previous) return previous;
  const opened = (await lstat(openedMarker(paths), { bigint: true })).ctimeNs;
  const changedSinceOpened = (info: BigIntStats) => info.ctimeNs > opened;
  const draft = openDraftState(lower, paths, state);
  const { files, behind, news, refused, pending } = draft;
  const saved: string[] = [];
  const changes: UserComputerDraftChange[] = [];
  const unsaved: UserComputerDraftChange[] = [];
  let truncated = false;
  let unsavedBeyond = 0;
  const managed = managedByPrograms(report);
  const shown = shownPath(report);
  const prefix = scopePrefix(report);
  const reported = (relative: string) => relative.startsWith(prefix) && !managed(relative);
  const holdModify = new Set((input.hold?.modify ?? []).map((file) => `${prefix}${file}`));
  const holdRemove = new Set((input.hold?.remove ?? []).map((file) => `${prefix}${file}`));
  const note = (relative: string, change: Omit<UserComputerDraftChange, "path" | "conflict">) => {
    if (!reported(relative)) return;
    if (changes.length >= report.limit) truncated = true;
    else changes.push({ path: shown(relative), conflict: false, ...change });
  };

  const othersChanged = async (relative: string, info: BigIntStats | null): Promise<boolean> => {
    if (news[relative] !== undefined && !managed(relative)) return true;
    const known = files[relative];
    if (!known)
      return behind[relative] !== undefined || (info !== null && changedSinceOpened(info));
    const version = info ? signature(info) : null;
    if (known.real === version) return false;
    if (info === null || known.real === null) return known.real !== undefined;
    return (
      known.sha256 === null ||
      (known.real !== undefined && known.real.split(":").at(-1) !== String(info.mode)) ||
      (await hashUnder(path.join(lower, relative), info, report.hashLimitBytes)) !== known.sha256
    );
  };

  const refuse = async (
    relative: string,
    change: Pick<UserComputerDraftChange, "kind" | "sha256Before" | "sha256After" | "sizeBytes">,
  ): Promise<void> => {
    delete pending[relative];
    if (input.othersRunning) refused[relative] = (await draftedVersion(draft, relative)) ?? null;
    else {
      await setAside(draft, relative);
      await takeLatest(draft, relative);
      news[relative] = randomUUID();
    }
    if (unsaved.length >= report.limit) unsavedBeyond++;
    else
      unsaved.push({
        path: shown(relative),
        ...change,
        conflict: true,
        pending: false,
        ...(news[relative] === undefined ? {} : { newsId: news[relative] }),
      });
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
    const held = pending[relative];
    if (held?.kind === "deleted" && held.lowerSignature === signature(info)) return;
    const before =
      reported(relative) || files[relative]
        ? await hashUnder(target, info, report.hashLimitBytes)
        : null;
    const change = {
      kind: "deleted",
      sha256Before: before,
      sha256After: null,
      sizeBytes: Number(info.size),
    } as const;
    if (await othersChanged(relative, info)) return refuse(relative, change);
    if (holdRemove.has(relative)) {
      pending[relative] = {
        kind: "deleted",
        lowerSignature: signature(info),
        upperSignature: null,
        sha256Before: before,
        sha256After: null,
      };
      return note(relative, { ...change, pending: true });
    }
    await rm(target, { force: true });
    files[relative] = ABSENT;
    saved.push(relative);
    note(relative, { ...change, pending: false });
  };

  const syncFile = async (relative: string, upperInfo: BigIntStats): Promise<void> => {
    const viewed = path.join(paths.view, relative);
    const target = path.join(lower, relative);
    const mark = signature(upperInfo);
    if (files[relative]?.signature === mark || pending[relative]?.upperSignature === mark) return;
    const current = await entry(viewed);
    if (!current || current.isDirectory()) return;
    const found = await entry(target);
    const existing = found?.isDirectory() ? null : found;
    const after = await hashUnder(viewed, current, report.hashLimitBytes);
    const before = existing ? await hashUnder(target, existing, report.hashLimitBytes) : null;
    const sameContent =
      existing !== null &&
      after !== null &&
      before === after &&
      existing.isSymbolicLink() === current.isSymbolicLink();
    if (existing && sameContent && existing.mode === current.mode) {
      files[relative] = { signature: mark, sha256: after, real: signature(existing) };
      delete pending[relative];
      delete behind[relative];
      return;
    }
    const change = {
      kind: existing ? "modified" : "created",
      sha256Before: before,
      sha256After: after,
      sizeBytes: Number(current.size),
    } as const;
    if (!found?.isDirectory() && (await othersChanged(relative, existing)))
      return refuse(relative, { ...change, kind: "modified" });
    if (existing && holdModify.has(relative) && !sameContent) {
      pending[relative] = {
        kind: "modified",
        lowerSignature: signature(existing),
        upperSignature: mark,
        sha256Before: before,
        sha256After: after,
      };
      return note(relative, { ...change, pending: true });
    }
    if (found?.isDirectory()) {
      await removeLower(relative);
      if (await entry(target)) return refuse(relative, change);
    }
    const expected = existing ? signature(existing) : null;
    const placed = await placeCopy(
      viewed,
      current,
      target,
      async () => (await versionOf(target)) === expected,
    );
    if (!placed) return refuse(relative, { ...change, kind: "modified" });
    files[relative] = { signature: mark, sha256: after, real: await versionOf(target) };
    delete refused[relative];
    delete behind[relative];
    saved.push(relative);
    if (!sameContent) note(relative, { ...change, pending: false });
  };

  const walk = async (relative: string): Promise<void> => {
    const upperDirectory = path.join(paths.upper, relative);
    const viewDirectory = path.join(paths.view, relative);
    const lowerDirectory = path.join(lower, relative);
    const viewInfo = await entry(viewDirectory);
    if (!viewInfo?.isDirectory()) return;
    const lowerInfo = await entry(lowerDirectory);
    if (lowerInfo && !lowerInfo.isDirectory()) {
      await removeLower(relative);
      if (await entry(lowerDirectory)) return;
    }
    if (!lowerInfo?.isDirectory()) await mkdir(lowerDirectory, { recursive: true });
    const seen = await names(viewDirectory);
    for (const name of await names(lowerDirectory))
      if (!seen.has(name) && !name.startsWith(COPY_IN_PROGRESS_PREFIX))
        await removeLower(path.posix.join(relative, name));
    for (const name of await names(upperDirectory)) {
      const child = path.posix.join(relative, name);
      if (child === UNSAVED_COPIES_DIRECTORY || name.startsWith(COPY_IN_PROGRESS_PREFIX)) continue;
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

  try {
    await walk("");
  } catch (error) {
    await writeState(paths, { ...state, ...draftRecord(draft) });
    await announce(paths, saved);
    throw error;
  }
  const result: UserComputerDraftSettleResult = {
    changes: [...unsaved, ...changes],
    truncated,
    pendingUntil: changes.some((change) => change.pending) ? (input.pendingUntil ?? null) : null,
    ...(unsavedBeyond > 0 ? { unsavedBeyond } : {}),
    ...(unsaved.length > 0 && input.othersRunning ? { unsavedWaits: true } : {}),
  };
  await writeState(paths, {
    ...state,
    ...draftRecord(draft),
    settled: { ...state.settled, [input.settleId]: result },
  });
  await announce(paths, saved);
  return result;
}

interface DraftInspection {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly report: UserComputerDraftReport;
}

export async function inspectDraft(input: DraftInspection): Promise<UserComputerTrialDraftChanges> {
  return inRealFileQueue(input.paths, () => inspect(input));
}

async function inspect(input: DraftInspection): Promise<UserComputerTrialDraftChanges> {
  const { lower, paths, report } = input;
  const state = await readState(paths);
  if (!state) return { changes: [], truncated: false };
  const draft = openDraftState(lower, paths, state);
  const managed = managedByPrograms(report);
  const shown = shownPath(report);
  const prefix = scopePrefix(report);
  const changes: UserComputerTrialDraftChange[] = [];
  let truncated = false;
  const note = (relative: string, change: Omit<UserComputerTrialDraftChange, "path">) => {
    if (!relative.startsWith(prefix) || managed(relative)) return;
    if (changes.length >= report.limit) truncated = true;
    else changes.push({ path: shown(relative), ...change });
  };
  const gone = async (relative: string): Promise<void> => {
    const target = path.join(lower, relative);
    const info = await entry(target);
    if (!info) return;
    if (info.isDirectory()) {
      for (const name of [...(await names(target))].sort())
        await gone(path.posix.join(relative, name));
      return;
    }
    if (draft.behind[relative] !== undefined && !(await hasUnsavedChange(draft, relative))) return;
    note(relative, { kind: "deleted", sha256: null, sizeBytes: Number(info.size) });
  };
  const written = async (relative: string, info: BigIntStats): Promise<void> => {
    if (!(await hasUnsavedChange(draft, relative))) return;
    const existing = await entry(path.join(lower, relative));
    if (existing?.isDirectory()) await gone(relative);
    const replaces = existing !== null && !existing.isDirectory();
    const sha256 = await hashUnder(path.join(paths.upper, relative), info, report.hashLimitBytes);
    if (
      replaces &&
      sha256 !== null &&
      sha256 === (await hashUnder(path.join(lower, relative), existing, report.hashLimitBytes))
    )
      return;
    note(relative, {
      kind: replaces ? "modified" : "created",
      sha256,
      sizeBytes: Number(info.size),
    });
  };
  const walk = async (relative: string): Promise<void> => {
    const seen = await names(path.join(paths.view, relative));
    for (const name of [...(await names(path.join(lower, relative)))].sort())
      if (!seen.has(name)) await gone(path.posix.join(relative, name));
    for (const name of [...(await names(path.join(paths.upper, relative)))].sort()) {
      const child = path.posix.join(relative, name);
      const info = await entry(path.join(paths.upper, child));
      if (!info || isWhiteout(info)) continue;
      if (info.isDirectory()) {
        const existing = await entry(path.join(lower, child));
        if (existing && !existing.isDirectory()) await gone(child);
        await walk(child);
      } else if (info.isFile() || info.isSymbolicLink()) await written(child, info);
    }
  };
  await walk("");
  return { changes, truncated };
}

export async function hasPendingChanges(paths: DraftPaths): Promise<boolean> {
  return Object.keys((await readState(paths))?.pending ?? {}).length > 0;
}

export async function retireDraft(paths: DraftPaths, timeoutMs: number): Promise<void> {
  await inRealFileQueue(paths, async () => {
    const state = await readState(paths);
    if (state) await writeState(paths, { ...state, retired: true });
  });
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
    await rm(paths.state, { force: true });
    await removeDraftLayers(paths, timeoutMs);
    return;
  }
  await writeState(paths, { ...state, pending });
}

interface PendingChangeApplication {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly hashLimitBytes: number;
  readonly timeoutMs: number;
}

export async function applyPendingChange(
  input: PendingChangeApplication,
): Promise<UserComputerDraftApplyResult> {
  return inRealFileQueue(input.paths, () => applyPending(input));
}

async function applyPending(
  input: PendingChangeApplication,
): Promise<UserComputerDraftApplyResult> {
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
    const files = { ...state.files, [relative]: ABSENT };
    await settlePending(paths, { ...state, files }, relative, input.timeoutMs);
    await announce(paths, [relative]);
    return { outcome: "applied", sha256Current: null };
  }
  const source = path.join(paths.upper, relative);
  const proposed = await entry(source);
  if (!proposed || proposed.isDirectory() || signature(proposed) !== change.upperSignature)
    return { outcome: "gone", sha256Current: change.sha256Before };
  await placeCopy(source, proposed, target);
  const files = {
    ...state.files,
    [relative]: {
      signature: change.upperSignature,
      sha256: change.sha256After,
      real: await versionOf(target),
    },
  };
  await settlePending(paths, { ...state, files }, relative, input.timeoutMs);
  await announce(paths, [relative]);
  return { outcome: "applied", sha256Current: change.sha256After };
}

export async function dropPendingChange(input: {
  readonly lower: string;
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly timeoutMs: number;
}): Promise<boolean> {
  const { paths } = input;
  const relative = pendingPath(input.scope, input.path);
  return inRealFileQueue(paths, async () => {
    const state = await readState(paths);
    const change = state?.pending?.[relative];
    if (!state || !change) return false;
    const files = {
      ...state.files,
      [relative]: {
        signature: change.upperSignature,
        sha256: change.sha256After,
        real: await versionOf(path.join(input.lower, relative)),
      },
    };
    await settlePending(
      paths,
      { ...state, files, behind: { ...state.behind, [relative]: randomUUID() } },
      relative,
      input.timeoutMs,
    );
    return true;
  });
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
  return readUpperFile(input.paths, relative, input.maxBytes);
}

async function readUpperFile(
  paths: DraftPaths,
  relative: string,
  maxBytes: number,
): Promise<UserComputerDraftFile> {
  const source = path.join(paths.upper, relative);
  const info = await entry(source);
  if (!info?.isFile()) return { content: null, truncated: false };
  const handle = await open(source, "r");
  try {
    const length = Math.min(Number(info.size), maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return { content: buffer.toString("base64"), truncated: Number(info.size) > maxBytes };
  } finally {
    await handle.close();
  }
}

export async function readDraftFile(input: {
  readonly paths: DraftPaths;
  readonly scope: string;
  readonly path: string;
  readonly maxBytes: number;
}): Promise<UserComputerDraftFile> {
  const relative = pendingPath(input.scope, input.path);
  const root = await realpath(input.paths.upper);
  const holder = await realpath(path.dirname(path.join(root, relative))).catch(() => null);
  if (holder !== path.dirname(path.join(root, relative)))
    return { content: null, truncated: false };
  return readUpperFile(input.paths, relative, input.maxBytes);
}
