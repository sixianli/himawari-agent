import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { PAIRED_DEVICE_ERROR_CODES, PairedDeviceError } from "./paired-device-service.js";

export const ACCOUNT_RESTORE_DAYS = 7;
export const ACCOUNT_DELETION_FILE = "account-deletion.json";

const FORMAT = 1;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const MAXIMUM_BYTES = 4096;

export interface AccountClosing {
  readonly requestedAt: string;
  readonly eraseAt: string;
  readonly erasingSince: string | null;
  readonly appsDisconnectedAt: string | null;
}

export interface AccountDeletionRecord {
  readonly closing: AccountClosing | null;
  readonly erasedAt: string | null;
}

export interface AccountPublicStatus {
  readonly closing: { readonly eraseAt: string; readonly erasing: boolean } | null;
  readonly erasedAt: string | null;
}

const NOTHING: AccountDeletionRecord = Object.freeze({ closing: null, erasedAt: null });

function isInstant(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isInstantOrNull(value: unknown): value is string | null {
  return value === null || isInstant(value);
}

function parseRecord(text: string): AccountDeletionRecord {
  const saved = JSON.parse(text) as {
    readonly format?: unknown;
    readonly closing?: Partial<Record<keyof AccountClosing, unknown>> | null;
    readonly erasedAt?: unknown;
  };
  const closing = saved.closing;
  if (
    saved.format !== FORMAT ||
    !isInstantOrNull(saved.erasedAt) ||
    closing === undefined ||
    (closing !== null &&
      !(
        isInstant(closing.requestedAt) &&
        isInstant(closing.eraseAt) &&
        isInstantOrNull(closing.erasingSince) &&
        isInstantOrNull(closing.appsDisconnectedAt)
      ))
  )
    throw new Error("ACCOUNT_DELETION_FILE_INVALID");
  return { closing: closing as AccountClosing | null, erasedAt: saved.erasedAt };
}

export async function readAccountDeletion(stateRoot: string): Promise<AccountDeletionRecord> {
  const file = path.join(stateRoot, ACCOUNT_DELETION_FILE);
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return NOTHING;
  if (!info.isFile() || info.size > MAXIMUM_BYTES) throw new Error("ACCOUNT_DELETION_FILE_INVALID");
  return parseRecord(await readFile(file, "utf8"));
}

async function writeAccountDeletion(
  stateRoot: string,
  record: AccountDeletionRecord,
): Promise<void> {
  const file = path.join(stateRoot, ACCOUNT_DELETION_FILE);
  const next = path.join(stateRoot, `.${ACCOUNT_DELETION_FILE}.${randomUUID()}`);
  try {
    const handle = await open(next, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify({ format: FORMAT, ...record })}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(next, file);
    const directory = await open(stateRoot, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

export interface AccountDeletionOptions {
  readonly stateRoot: string;
  readonly now?: () => Date;
  readonly onClosed?: () => void;
  readonly onRestored?: () => void;
}

export class AccountDeletion {
  readonly #options: AccountDeletionOptions;
  #turn: Promise<unknown> = Promise.resolve();

  constructor(options: AccountDeletionOptions) {
    this.#options = options;
  }

  #now(): Date {
    return (this.#options.now ?? (() => new Date()))();
  }

  #inTurn<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(operation, operation);
    this.#turn = result.catch(() => undefined);
    return result;
  }

  #eraseAt(from: Date): string {
    return new Date(from.getTime() + ACCOUNT_RESTORE_DAYS * DAY_MILLISECONDS).toISOString();
  }

  read(): Promise<AccountDeletionRecord> {
    return readAccountDeletion(this.#options.stateRoot);
  }

  preview(): { readonly eraseAt: string } {
    return { eraseAt: this.#eraseAt(this.#now()) };
  }

  async publicStatus(): Promise<AccountPublicStatus> {
    const { closing, erasedAt } = await this.read();
    return {
      closing: closing && {
        eraseAt: closing.eraseAt,
        erasing: closing.erasingSince !== null,
      },
      erasedAt,
    };
  }

  close(): Promise<{ readonly eraseAt: string }> {
    return this.#inTurn(async () => {
      const current = await this.read();
      if (current.closing) return { eraseAt: current.closing.eraseAt };
      const now = this.#now();
      const eraseAt = this.#eraseAt(now);
      await writeAccountDeletion(this.#options.stateRoot, {
        ...current,
        closing: {
          requestedAt: now.toISOString(),
          eraseAt,
          erasingSince: null,
          appsDisconnectedAt: null,
        },
      });
      this.#options.onClosed?.();
      return { eraseAt };
    });
  }

  signIn<T extends { readonly kind: string }>(accept: () => Promise<T>): Promise<T> {
    return this.#inTurn(async () => {
      const current = await this.read();
      if (current.closing?.erasingSince)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.ACCOUNT_ERASING, 410);
      const result = await accept();
      if (current.closing && result.kind === "signed_in") {
        await writeAccountDeletion(this.#options.stateRoot, { ...current, closing: null });
        this.#options.onRestored?.();
      }
      return result;
    });
  }

  beginErasing(): Promise<AccountClosing | null> {
    return this.#inTurn(async () => {
      const current = await this.read();
      const now = this.#now();
      if (!current.closing || Date.parse(current.closing.eraseAt) > now.getTime()) return null;
      if (current.closing.erasingSince) return current.closing;
      const closing = { ...current.closing, erasingSince: now.toISOString() };
      await writeAccountDeletion(this.#options.stateRoot, { ...current, closing });
      return closing;
    });
  }

  appsDisconnected(): Promise<void> {
    return this.#inTurn(async () => {
      const current = await this.read();
      if (!current.closing?.erasingSince || current.closing.appsDisconnectedAt) return;
      await writeAccountDeletion(this.#options.stateRoot, {
        ...current,
        closing: { ...current.closing, appsDisconnectedAt: this.#now().toISOString() },
      });
    });
  }
}
