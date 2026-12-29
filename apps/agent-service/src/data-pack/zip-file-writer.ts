import { type FileHandle, open } from "node:fs/promises";
import { Readable } from "node:stream";
import { crc32, createDeflateRaw } from "node:zlib";

const encoder = new TextEncoder();
const SIZE_LIMIT = 0xffffffff;
const ENTRY_LIMIT = 0xffff;
const STORED = 0;
const DEFLATED = 8;
const UTF8_NAMES = 0x0800;
const PLAIN_VERSION = 20;
const ZIP64_VERSION = 45;
const ZIP64_EXTRA_ID = 0x0001;

export interface ZipFileWriterOptions {
  readonly modifiedAt: string;
  readonly zip64From?: number;
}

export interface ZipEntryInput {
  readonly name: string;
  readonly expectedBytes: number;
  readonly compress: boolean;
  readonly content: Iterable<Uint8Array> | AsyncIterable<Uint8Array>;
}

export interface ZipFileSummary {
  readonly entries: number;
  readonly sizeBytes: number;
}

interface WrittenEntry {
  readonly name: Uint8Array;
  readonly method: number;
  readonly checksum: number;
  readonly packedBytes: number;
  readonly plainBytes: number;
  readonly offset: number;
}

function dosDateTime(iso: string): { readonly time: number; readonly date: number } {
  const instant = new Date(iso);
  const year = Math.max(instant.getUTCFullYear(), 1980);
  return {
    time:
      (instant.getUTCHours() << 11) |
      (instant.getUTCMinutes() << 5) |
      Math.floor(instant.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((instant.getUTCMonth() + 1) << 5) | instant.getUTCDate(),
  };
}

function zip64Extra(values: readonly number[]): Uint8Array {
  if (values.length === 0) return new Uint8Array();
  const view = new DataView(new ArrayBuffer(4 + values.length * 8));
  view.setUint16(0, ZIP64_EXTRA_ID, true);
  view.setUint16(2, values.length * 8, true);
  values.forEach((value, index) => {
    view.setBigUint64(4 + index * 8, BigInt(value), true);
  });
  return new Uint8Array(view.buffer);
}

export class ZipFileWriter {
  readonly #handle: FileHandle;
  readonly #time: number;
  readonly #date: number;
  readonly #zip64From: number;
  readonly #entries: WrittenEntry[] = [];
  #offset = 0;

  private constructor(handle: FileHandle, options: ZipFileWriterOptions) {
    this.#handle = handle;
    const { time, date } = dosDateTime(options.modifiedAt);
    this.#time = time;
    this.#date = date;
    this.#zip64From = options.zip64From ?? SIZE_LIMIT;
  }

  static async create(path: string, options: ZipFileWriterOptions): Promise<ZipFileWriter> {
    return new ZipFileWriter(await open(path, "wx+", 0o600), options);
  }

  async add(input: ZipEntryInput): Promise<{ readonly plainBytes: number }> {
    const start = this.#offset;
    const name = encoder.encode(input.name);
    const wide = input.expectedBytes + input.expectedBytes / 1000 + 1024 >= this.#zip64From;
    const method = input.compress ? DEFLATED : STORED;
    try {
      await this.#write(
        this.#localHeader({ name, method, checksum: 0, packed: 0, plain: 0, wide }),
      );
      let checksum = 0;
      let plainBytes = 0;
      const measured = async function* (content: ZipEntryInput["content"]) {
        for await (const chunk of content) {
          checksum = crc32(chunk, checksum);
          plainBytes += chunk.byteLength;
          yield chunk;
        }
      };
      const bodyStart = this.#offset;
      const body = input.compress ? deflated(measured(input.content)) : measured(input.content);
      for await (const chunk of body) await this.#write(chunk as Uint8Array);
      const packedBytes = this.#offset - bodyStart;
      if (!wide && Math.max(plainBytes, packedBytes) >= this.#zip64From)
        throw new Error("DATA_PACK_ENTRY_GREW");
      const header = this.#localHeader({
        name,
        method,
        checksum,
        packed: packedBytes,
        plain: plainBytes,
        wide,
      });
      await this.#handle.write(header, 0, header.byteLength, start);
      this.#entries.push({ name, method, checksum, packedBytes, plainBytes, offset: start });
      return { plainBytes };
    } catch (error) {
      await this.#handle.truncate(start);
      this.#offset = start;
      throw error;
    }
  }

  async finish(): Promise<ZipFileSummary> {
    const directoryStart = this.#offset;
    for (const entry of this.#entries) await this.#write(this.#directoryEntry(entry));
    const directoryBytes = this.#offset - directoryStart;
    const count = this.#entries.length;
    const wide =
      count >= ENTRY_LIMIT ||
      directoryBytes >= this.#zip64From ||
      directoryStart >= this.#zip64From;
    if (wide) await this.#write(this.#zip64End(count, directoryBytes, directoryStart));
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, wide ? ENTRY_LIMIT : count, true);
    end.setUint16(10, wide ? ENTRY_LIMIT : count, true);
    end.setUint32(12, wide ? SIZE_LIMIT : directoryBytes, true);
    end.setUint32(16, wide ? SIZE_LIMIT : directoryStart, true);
    await this.#write(new Uint8Array(end.buffer));
    await this.#handle.sync();
    await this.#handle.close();
    return { entries: count, sizeBytes: this.#offset };
  }

  async abandon(): Promise<void> {
    await this.#handle.close();
  }

  async #write(chunk: Uint8Array): Promise<void> {
    let written = 0;
    while (written < chunk.byteLength) {
      const { bytesWritten } = await this.#handle.write(
        chunk,
        written,
        chunk.byteLength - written,
        this.#offset,
      );
      written += bytesWritten;
      this.#offset += bytesWritten;
    }
  }

  #localHeader(input: {
    readonly name: Uint8Array;
    readonly method: number;
    readonly checksum: number;
    readonly packed: number;
    readonly plain: number;
    readonly wide: boolean;
  }): Uint8Array {
    const extra = input.wide ? zip64Extra([input.plain, input.packed]) : new Uint8Array();
    const view = new DataView(new ArrayBuffer(30));
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, input.wide ? ZIP64_VERSION : PLAIN_VERSION, true);
    view.setUint16(6, UTF8_NAMES, true);
    view.setUint16(8, input.method, true);
    view.setUint16(10, this.#time, true);
    view.setUint16(12, this.#date, true);
    view.setUint32(14, input.checksum, true);
    view.setUint32(18, input.wide ? SIZE_LIMIT : input.packed, true);
    view.setUint32(22, input.wide ? SIZE_LIMIT : input.plain, true);
    view.setUint16(26, input.name.byteLength, true);
    view.setUint16(28, extra.byteLength, true);
    return Buffer.concat([new Uint8Array(view.buffer), input.name, extra]);
  }

  #directoryEntry(entry: WrittenEntry): Uint8Array {
    const wide = (value: number) => value >= this.#zip64From;
    const extra = zip64Extra([entry.plainBytes, entry.packedBytes, entry.offset].filter(wide));
    const view = new DataView(new ArrayBuffer(46));
    const version = extra.byteLength > 0 ? ZIP64_VERSION : PLAIN_VERSION;
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, version, true);
    view.setUint16(6, version, true);
    view.setUint16(8, UTF8_NAMES, true);
    view.setUint16(10, entry.method, true);
    view.setUint16(12, this.#time, true);
    view.setUint16(14, this.#date, true);
    view.setUint32(16, entry.checksum, true);
    view.setUint32(20, wide(entry.packedBytes) ? SIZE_LIMIT : entry.packedBytes, true);
    view.setUint32(24, wide(entry.plainBytes) ? SIZE_LIMIT : entry.plainBytes, true);
    view.setUint16(28, entry.name.byteLength, true);
    view.setUint16(30, extra.byteLength, true);
    view.setUint32(42, wide(entry.offset) ? SIZE_LIMIT : entry.offset, true);
    return Buffer.concat([new Uint8Array(view.buffer), entry.name, extra]);
  }

  #zip64End(count: number, directoryBytes: number, directoryStart: number): Uint8Array {
    const recordAt = this.#offset;
    const view = new DataView(new ArrayBuffer(56 + 20));
    view.setUint32(0, 0x06064b50, true);
    view.setBigUint64(4, 44n, true);
    view.setUint16(12, ZIP64_VERSION, true);
    view.setUint16(14, ZIP64_VERSION, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(directoryBytes), true);
    view.setBigUint64(48, BigInt(directoryStart), true);
    view.setUint32(56, 0x07064b50, true);
    view.setBigUint64(64, BigInt(recordAt), true);
    view.setUint32(72, 1, true);
    return new Uint8Array(view.buffer);
  }
}

async function* deflated(content: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  const source = Readable.from(content, { objectMode: true });
  const packer = createDeflateRaw();
  source.on("error", (error) => packer.destroy(error));
  source.pipe(packer);
  for await (const chunk of packer) yield chunk as Uint8Array;
}
