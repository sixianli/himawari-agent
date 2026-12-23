import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const RETIRED_MAIL_ADDRESSES_FILE = "retired-mail-addresses.json";
const VERSION = 1;

function digest(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
}

async function read(directory: string): Promise<ReadonlySet<string>> {
  let text: string;
  try {
    text = await readFile(path.join(directory, RETIRED_MAIL_ADDRESSES_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw error;
  }
  const kept: unknown = JSON.parse(text);
  if (
    typeof kept !== "object" ||
    kept === null ||
    !("version" in kept && kept.version === VERSION) ||
    !("sha256" in kept && Array.isArray(kept.sha256)) ||
    !kept.sha256.every((entry) => typeof entry === "string" && /^[0-9a-f]{64}$/u.test(entry))
  )
    throw new Error("RETIRED_MAIL_ADDRESSES_INVALID");
  return new Set(kept.sha256 as string[]);
}

export async function retiredMailAddresses(
  directory: string,
): Promise<(address: string) => boolean> {
  const retired = await read(directory);
  return (address) => retired.has(digest(address));
}

export async function retireMailAddresses(
  directory: string,
  addresses: readonly string[],
): Promise<void> {
  const sha256 = [...new Set([...(await read(directory)), ...addresses.map(digest)])].sort();
  const file = path.join(directory, RETIRED_MAIL_ADDRESSES_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: VERSION, sha256 }), { mode: 0o600 });
  await rename(temporary, file);
}
