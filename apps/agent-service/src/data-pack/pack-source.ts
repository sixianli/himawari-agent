import { createReadStream } from "node:fs";

export interface PackSource {
  readonly bytes: number;
  read(): AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}

const READ_CHUNK_BYTES = 1024 * 1024;

export function memorySource(content: Uint8Array): PackSource {
  return {
    bytes: content.byteLength,
    *read() {
      for (let offset = 0; offset < content.byteLength; offset += READ_CHUNK_BYTES)
        yield content.subarray(offset, offset + READ_CHUNK_BYTES);
    },
  };
}

export function fileSource(path: string, bytes: number): PackSource {
  return {
    bytes,
    async *read() {
      for await (const chunk of createReadStream(path, { highWaterMark: READ_CHUNK_BYTES }))
        yield chunk as Uint8Array;
    },
  };
}
