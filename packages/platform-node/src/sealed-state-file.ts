import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadRecord,
  PayloadRef,
} from "@himawari-agent/application";

const FILE_VERSION = 1;

export interface SealedStateFileOptions {
  readonly scope: Pick<OwnerRuleScope, "ownerId" | "agentId">;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly stateRoot: string;
}

const fileOf = (stateRoot: string, name: string) => path.join(stateRoot, "evals", name);

async function stored(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function sealedStateFileWaits(stateRoot: string, name: string): Promise<boolean> {
  return (await stored(fileOf(stateRoot, name))) !== undefined;
}

export async function readSealedStateFile(
  options: SealedStateFileOptions,
  name: string,
  invalid: () => Error,
): Promise<string | undefined> {
  const content = await stored(fileOf(options.stateRoot, name));
  if (content === undefined) return undefined;
  const { version, payload } = JSON.parse(content) as {
    readonly version: unknown;
    readonly payload: Omit<PayloadRecord, "ciphertext"> & { readonly ciphertext: string };
  };
  if (version !== FILE_VERSION) throw invalid();
  const plaintext = await options.protector.unprotect({
    ...options.scope,
    payload: {
      ...payload,
      ciphertext: new Uint8Array(Buffer.from(payload.ciphertext, "base64")),
    },
  });
  return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}

export async function writeSealedStateFile(
  options: SealedStateFileOptions & { readonly now: string },
  name: string,
  ref: string,
  content: string,
): Promise<void> {
  const file = fileOf(options.stateRoot, name);
  const payload = await options.protector.protect({
    ...options.scope,
    ref: ref as PayloadRef,
    contentType: "application/json",
    dataClassification: "private",
    plaintext: new TextEncoder().encode(content),
    createdAt: options.now,
  });
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const opening = `${file}.new`;
  await writeFile(
    opening,
    `${JSON.stringify({
      version: FILE_VERSION,
      payload: { ...payload, ciphertext: Buffer.from(payload.ciphertext).toString("base64") },
    })}\n`,
    { mode: 0o600 },
  );
  await rename(opening, file);
}

export async function removeSealedStateFile(stateRoot: string, name: string): Promise<void> {
  await rm(fileOf(stateRoot, name), { force: true });
}
