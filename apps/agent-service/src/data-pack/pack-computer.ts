import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import type { UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import {
  COMPUTER_DOCUMENT_TEXT_SCRIPT,
  DOCUMENT_TEXT_OLD_FORMAT,
} from "../production-computer-place-script.js";
import type { ComputerFileRequest, DataPackPorts, DocumentText } from "./build-data-pack.js";

const CHUNK_BYTES = 4 * 1024 * 1024;
const DOCUMENT_TEXT_BYTES = 64 * 1024 * 1024;
const STEP_DEADLINE_MS = 10 * 60_000;
const SMALL_OUTPUT_BYTES = 4096;

export type DataPackComputer = Pick<DataPackPorts, "documentText" | "copyFromComputer">;

const unreadable = (reason: string): DocumentText => ({ state: "unreadable", reason });

export const NO_DATA_PACK_COMPUTER: DataPackComputer = {
  documentText: async () => unreadable("没有能读这种文件的电脑，没法检查里面有没有密码。"),
  copyFromComputer: async () => null,
};

export function createDataPackComputer(options: {
  readonly computers: Pick<UserComputers, "exec">;
  readonly ownerId: string;
  readonly workspace: string;
  readonly now: () => number;
}): DataPackComputer {
  const run = (argv: readonly string[], maxOutputBytes: number, stdin?: Uint8Array) =>
    options.computers.exec({
      ownerId: options.ownerId,
      argv,
      ...(stdin ? { stdin } : {}),
      cwd: options.workspace,
      allowedDomains: [],
      deadlineAt: new Date(options.now() + STEP_DEADLINE_MS).toISOString(),
      maxOutputBytes,
    });
  const upload = async (file: string, directory: string, name: string) => {
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(CHUNK_BYTES);
      for (let first = true; ; first = false) {
        const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
        if (bytesRead === 0 && !first) return true;
        const written = await run(
          [
            "sh",
            "-c",
            'umask 077 && mkdir -p "$1" && cat >> "$1/$2"',
            "himawari-pack",
            directory,
            name,
          ],
          SMALL_OUTPUT_BYTES,
          buffer.subarray(0, bytesRead),
        );
        if (written.exitCode !== 0) return false;
        if (bytesRead < CHUNK_BYTES) return true;
      }
    } finally {
      await handle.close();
    }
  };
  const sizeOf = async (relativePath: string) => {
    const found = await run(
      ["sh", "-c", 'test -f "$1" && stat -c %s -- "$1"', "himawari-pack", relativePath],
      SMALL_OUTPUT_BYTES,
    );
    return found.exitCode === 0 ? Number(new TextDecoder().decode(found.stdout).trim()) : null;
  };
  const download = async (relativePath: string, bytes: number, target: string) => {
    const handle = await open(target, "wx", 0o600);
    try {
      for (let offset = 0; offset < bytes; ) {
        const part = await run(
          [
            "sh",
            "-c",
            'tail -c "+$2" -- "$1" | head -c "$3"',
            "himawari-pack",
            relativePath,
            String(offset + 1),
            String(CHUNK_BYTES),
          ],
          CHUNK_BYTES,
        );
        const wanted = Math.min(CHUNK_BYTES, bytes - offset);
        if (part.exitCode !== 0 || part.stdout.byteLength !== wanted)
          throw new Error("COMPUTER_COPY_INCOMPLETE");
        await handle.write(part.stdout);
        offset += wanted;
      }
    } finally {
      await handle.close();
    }
  };
  return {
    async documentText({ file, name }) {
      const directory = `/tmp/himawari-pack-${randomUUID()}`;
      const as = `document${path.posix.extname(name).toLowerCase()}`;
      if (!(await upload(file, directory, as)))
        return unreadable("送去检查的时候出错了，不知道里面有没有密码。");
      const read = await run(
        ["python3", "-I", "-c", COMPUTER_DOCUMENT_TEXT_SCRIPT, directory, as],
        DOCUMENT_TEXT_BYTES,
      );
      if (read.exitCode === DOCUMENT_TEXT_OLD_FORMAT)
        return unreadable("是老格式的办公文件，读不出里面的字。");
      if (read.exitCode !== 0) return unreadable("打不开（可能加了密码），读不出里面的字。");
      if (read.truncated) return unreadable("里面的字太多，没有全部检查完。");
      const text = new TextDecoder().decode(read.stdout);
      return text.trim() === ""
        ? unreadable("里面没有能读出来的字，多半是扫描件。")
        : { state: "text", text };
    },
    async copyFromComputer({ paths, expectedBytes, target }: ComputerFileRequest) {
      for (const candidate of paths) {
        const bytes = await sizeOf(candidate);
        if (bytes === null || (expectedBytes !== null && bytes !== expectedBytes)) continue;
        await download(candidate, bytes, target);
        return bytes;
      }
      return null;
    },
  };
}
