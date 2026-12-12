import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { type FrameResolver, NO_SYMBOLS, type StackFrame } from "./call-stack.js";

export const APP_SYMBOLS_SCHEMA = "himawari-app-symbols.v1";
export const APP_SYMBOLS_UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/u;
const CACHED_TABLES = 4;

export interface SymbolTable {
  readonly uuid: string;
  readonly binary: string;
  readonly functionStarts: Uint32Array;
  readonly functionNames: Uint32Array;
  readonly names: readonly string[];
  readonly files: readonly string[];
  readonly lineAddresses: Uint32Array;
  readonly lineFiles: Uint32Array;
  readonly lineNumbers: Uint32Array;
}

function words(encoded: unknown, field: string): Uint32Array {
  if (typeof encoded !== "string") throw new Error(`APP_SYMBOLS_INVALID ${field}`);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length % 4 !== 0) throw new Error(`APP_SYMBOLS_INVALID ${field}`);
  const values = new Uint32Array(bytes.length / 4);
  for (let index = 0; index < values.length; index += 1)
    values[index] = bytes.readUInt32LE(index * 4);
  return values;
}

function summed(values: Uint32Array, field: string): Uint32Array {
  let total = 0;
  for (let index = 0; index < values.length; index += 1) {
    total += values[index] as number;
    if (total >= 2 ** 32) throw new Error(`APP_SYMBOLS_INVALID ${field}`);
    values[index] = total;
  }
  return values;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    throw new Error(`APP_SYMBOLS_INVALID ${field}`);
  return value as string[];
}

function inRange(indexes: Uint32Array, size: number, field: string): void {
  for (const index of indexes) if (index >= size) throw new Error(`APP_SYMBOLS_INVALID ${field}`);
}

export function decodeSymbolTable(input: unknown): SymbolTable {
  const table = input as Record<string, Record<string, unknown> | unknown>;
  if (
    !table ||
    typeof table !== "object" ||
    table["schema"] !== APP_SYMBOLS_SCHEMA ||
    typeof table["uuid"] !== "string" ||
    !APP_SYMBOLS_UUID.test(table["uuid"]) ||
    typeof table["binary"] !== "string"
  )
    throw new Error("APP_SYMBOLS_INVALID header");
  const functions = (table["functions"] ?? {}) as Record<string, unknown>;
  const lines = (table["lines"] ?? {}) as Record<string, unknown>;
  const names = strings(table["names"], "names");
  const files = strings(table["files"], "files");
  const functionStarts = summed(words(functions["start"], "functions.start"), "functions.start");
  const functionNames = words(functions["name"], "functions.name");
  const lineAddresses = summed(words(lines["address"], "lines.address"), "lines.address");
  const lineFiles = words(lines["file"], "lines.file");
  const lineNumbers = words(lines["line"], "lines.line");
  if (
    functionNames.length !== functionStarts.length ||
    lineFiles.length !== lineAddresses.length ||
    lineNumbers.length !== lineAddresses.length
  )
    throw new Error("APP_SYMBOLS_INVALID lengths");
  inRange(functionNames, names.length, "functions.name");
  inRange(lineFiles, files.length, "lines.file");
  return {
    uuid: table["uuid"],
    binary: table["binary"],
    functionStarts,
    functionNames,
    names,
    files,
    lineAddresses,
    lineFiles,
    lineNumbers,
  };
}

function lastAtOrBefore(sorted: Uint32Array, value: number): number {
  let low = 0;
  let high = sorted.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] as number) <= value) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

export function lookupFrame(table: SymbolTable, frame: StackFrame) {
  if (frame.offset === null) return null;
  const address = frame.top || frame.offset === 0 ? frame.offset : frame.offset - 1;
  const fn = lastAtOrBefore(table.functionStarts, address);
  if (fn < 0) return null;
  const name = table.names[table.functionNames[fn] as number] as string;
  const row = lastAtOrBefore(table.lineAddresses, address);
  const file = row < 0 ? "" : (table.files[table.lineFiles[row] as number] as string);
  const line = row < 0 ? 0 : (table.lineNumbers[row] as number);
  return { name, location: file && line ? `${file}:${line}` : null };
}

export function resolverFor(tables: readonly SymbolTable[]): FrameResolver {
  if (!tables.length) return NO_SYMBOLS;
  const byUuid = new Map(tables.map((table) => [table.uuid, table]));
  return (frame) => {
    const table = frame.uuid ? byUuid.get(frame.uuid.toUpperCase()) : undefined;
    return table ? lookupFrame(table, frame) : null;
  };
}

export function appSymbolsReader(
  directory: string,
): (uuids: readonly string[]) => Promise<FrameResolver> {
  const cache = new Map<string, SymbolTable | null>();
  const load = async (uuid: string): Promise<SymbolTable | null> => {
    if (cache.has(uuid)) {
      const table = cache.get(uuid) ?? null;
      cache.delete(uuid);
      cache.set(uuid, table);
      return table;
    }
    let table: SymbolTable | null = null;
    try {
      const packed = await readFile(path.join(directory, `${uuid}.json.gz`));
      const decoded = decodeSymbolTable(JSON.parse(gunzipSync(packed).toString("utf8")));
      table = decoded.uuid === uuid ? decoded : null;
    } catch {
      table = null;
    }
    if (table) {
      cache.set(uuid, table);
      while (cache.size > CACHED_TABLES) cache.delete(cache.keys().next().value as string);
    }
    return table;
  };
  return async (uuids) => {
    const wanted = [...new Set(uuids.map((uuid) => uuid.toUpperCase()))].filter((uuid) =>
      APP_SYMBOLS_UUID.test(uuid),
    );
    const tables = await Promise.all(wanted.map(load));
    return resolverFor(tables.filter((table): table is SymbolTable => table !== null));
  };
}
