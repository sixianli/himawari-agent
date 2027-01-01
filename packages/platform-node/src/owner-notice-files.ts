import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  type OwnerNotice,
  type OwnerNoticeOccurrence,
  type OwnerNoticeWords,
  PUSH_LOCALES,
  type PushLocale,
} from "@himawari-agent/application";

const DIRECTORY = "owner-notices";
const FILE = /^[0-9a-f]{32}\.json$/u;

function directoryOf(stateRoot: string): string {
  return path.join(stateRoot, DIRECTORY);
}

function isWords(value: unknown): value is OwnerNoticeWords {
  const words = value as Partial<OwnerNoticeWords> | null | undefined;
  return typeof words?.title === "string" && typeof words.body === "string";
}

function parse(id: string, text: string): OwnerNotice | undefined {
  try {
    const value = JSON.parse(text) as Partial<OwnerNotice> | null;
    if (!value || typeof value.at !== "string" || Number.isNaN(Date.parse(value.at)))
      return undefined;
    if (!PUSH_LOCALES.every((locale) => isWords(value.words?.[locale]))) return undefined;
    return { id, at: value.at, words: value.words as OwnerNotice["words"] };
  } catch {
    return undefined;
  }
}

export function ownerNotice({ kind, occurrence, at, words }: OwnerNoticeOccurrence): OwnerNotice {
  const id = createHash("sha256")
    .update(JSON.stringify([kind, occurrence]))
    .digest("hex")
    .slice(0, 32);
  return {
    id,
    at,
    words: Object.fromEntries(
      PUSH_LOCALES.map((locale) => [locale, words(locale)]),
    ) as unknown as Record<PushLocale, OwnerNoticeWords>,
  };
}

export async function keepOwnerNotice(stateRoot: string, notice: OwnerNotice): Promise<void> {
  const directory = directoryOf(stateRoot);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${notice.id}-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify({ at: notice.at, words: notice.words }));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path.join(directory, `${notice.id}.json`));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function listOwnerNotices(stateRoot: string): Promise<{
  readonly notices: readonly OwnerNotice[];
  readonly unreadable: readonly string[];
}> {
  const directory = directoryOf(stateRoot);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const notices: OwnerNotice[] = [];
  const unreadable: string[] = [];
  for (const name of names.filter((entry) => FILE.test(entry))) {
    const id = name.slice(0, -".json".length);
    const text = await readFile(path.join(directory, name), "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (text === undefined) continue;
    const notice = parse(id, text);
    if (notice) notices.push(notice);
    else unreadable.push(id);
  }
  notices.sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id));
  return { notices, unreadable };
}

export async function forgetOwnerNotice(stateRoot: string, id: string): Promise<void> {
  await rm(path.join(directoryOf(stateRoot), `${id}.json`), { force: true });
}
