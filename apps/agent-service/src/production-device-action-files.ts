import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DeviceActionRecord } from "@himawari-agent/application";
import {
  DEVICE_ACTION_FILE_PARTS,
  type DeviceActionFileBegin,
  type DeviceActionFilePart,
  type DeviceActionFiles,
  type DeviceChatFile,
  type DeviceChatFileChunk,
  type DeviceChatFileComplete,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "@himawari-agent/platform-node";
import { chatFileName, chatImageMediaType } from "./production-chat-files.js";
import { type ShelvedUpload, UploadShelf } from "./upload-shelf.js";

const ORIGINAL: DeviceActionFilePart = "original";
const SHEET: DeviceActionFilePart = "sheet";
const HANDED_OVER = ".handed-over";
const SWEEP_MARGIN_MS = 60_000;
const SHA256 = /^[a-f0-9]{64}$/u;
const TAKING_STATES: readonly DeviceActionRecord["state"][] = ["delivered", "result_unknown"];

interface ActionUpload extends ShelvedUpload {
  readonly actionId: string;
  readonly part: DeviceActionFilePart;
  readonly mediaType?: string;
  readonly complete?: true;
}

export interface DeviceActionPicture {
  readonly mimeType: string;
  readonly data: string;
}

export interface DeviceActionBrought {
  readonly sheets: readonly DeviceActionPicture[];
  readonly pictures: readonly DeviceActionPicture[];
  readonly originals: readonly { readonly name: string; readonly bytes: Uint8Array }[];
}

export interface ProductionDeviceActionFilesOptions {
  readonly directory: string;
  readonly action: (id: string) => Promise<DeviceActionRecord | undefined>;
  readonly handedOver: (deviceId: string, actionId: string) => Promise<string | undefined>;
  readonly keptMilliseconds: () => number;
  readonly now: () => number;
}

function uploadIdOf(input: {
  readonly ownerId: string;
  readonly deviceId: string;
  readonly actionId: string;
  readonly part: DeviceActionFilePart;
}): string {
  return createHash("sha256")
    .update([input.ownerId, input.deviceId, input.actionId, input.part].join("\u0000"))
    .digest("hex")
    .slice(0, 40);
}

export class ProductionDeviceActionFiles implements DeviceActionFiles {
  readonly #options: ProductionDeviceActionFilesOptions;
  readonly #shelf: UploadShelf<ActionUpload>;
  #sweeping: NodeJS.Timeout | undefined;

  constructor(options: ProductionDeviceActionFilesOptions) {
    this.#options = options;
    this.#shelf = new UploadShelf(options.directory);
  }

  async begin(input: DeviceActionFileBegin) {
    const action = await this.#options.action(input.actionId);
    if (!action || action.deviceId !== input.deviceId || !TAKING_STATES.includes(action.state))
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_UNKNOWN, 404);
    await this.#sweep();
    this.#sweepLater();
    const { ownerId } = input.scope;
    const { deviceId, actionId, part, bytes, sha256 } = input;
    const uploadId = uploadIdOf({ ownerId, deviceId, actionId, part });
    return this.#shelf.serial(uploadId, async () => {
      const existing = await this.#shelf.read(uploadId);
      if (existing && existing.sha256 === sha256 && existing.bytes === bytes)
        return { uploadId, received: await this.#shelf.received(uploadId) };
      await this.#shelf.remove(uploadId);
      await this.#shelf.write(uploadId, {
        ownerId,
        deviceId,
        actionId,
        part,
        name: chatFileName(input.name),
        bytes,
        sha256,
      });
      return { uploadId, received: 0 };
    });
  }

  async handOver(bytes: Uint8Array): Promise<string> {
    this.#sweepLater();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return this.#shelf.serial(sha256, async () => {
      const file = this.#handedOverPath(sha256);
      await mkdir(this.#options.directory, { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, file);
      return sha256;
    });
  }

  async handedOver(input: { readonly deviceId: string; readonly actionId: string }) {
    const sha256 = await this.#options.handedOver(input.deviceId, input.actionId);
    if (sha256 === undefined || !SHA256.test(sha256)) return undefined;
    const filePath = this.#handedOverPath(sha256);
    const found = await stat(filePath).catch(() => undefined);
    return found ? { filePath, bytes: found.size } : undefined;
  }

  #handedOverPath(sha256: string): string {
    return path.join(this.#options.directory, `${sha256}${HANDED_OVER}`);
  }

  clearAbandoned(): void {
    void this.#sweep().catch(() => undefined);
  }

  async #sweep(): Promise<void> {
    await this.#shelf.sweep(this.#options.now() - this.#options.keptMilliseconds());
  }

  #sweepLater(): void {
    clearTimeout(this.#sweeping);
    this.#sweeping = setTimeout(
      () => this.clearAbandoned(),
      this.#options.keptMilliseconds() + SWEEP_MARGIN_MS,
    );
    this.#sweeping.unref();
  }

  chunk(input: DeviceChatFileChunk) {
    return this.#shelf.chunk(input, (state) => state.complete === true);
  }

  async complete(input: DeviceChatFileComplete): Promise<DeviceChatFile> {
    return this.#shelf.serial(input.uploadId, async () => {
      const state = await this.#shelf.owned(input.uploadId, input);
      const file = await this.#shelf.whole(input.uploadId, state);
      const mediaType =
        state.part === ORIGINAL ? undefined : chatImageMediaType(await readFile(file));
      if (state.part !== ORIGINAL && !mediaType) {
        await this.#shelf.remove(input.uploadId);
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_IMAGE_UNREADABLE, 415);
      }
      await this.#shelf.write(input.uploadId, {
        ...state,
        complete: true,
        ...(mediaType ? { mediaType } : {}),
      });
      return {
        ref: `device-action-file:${input.uploadId}`,
        original: null,
        name: state.name,
        bytes: state.bytes,
        kind: mediaType ? "image" : "file",
        placed: false,
      };
    });
  }

  async take(input: {
    readonly ownerId: string;
    readonly deviceId: string;
    readonly actionId: string;
  }): Promise<DeviceActionBrought> {
    const sheets: DeviceActionPicture[] = [];
    const pictures: DeviceActionPicture[] = [];
    const originals: { name: string; bytes: Uint8Array }[] = [];
    for (const part of DEVICE_ACTION_FILE_PARTS) {
      const uploadId = uploadIdOf({ ...input, part });
      await this.#shelf.serial(uploadId, async () => {
        const state = await this.#shelf.read(uploadId);
        if (state?.complete) {
          const bytes = await readFile(this.#shelf.paths(uploadId).part);
          if (state.mediaType)
            (part === SHEET ? sheets : pictures).push({
              mimeType: state.mediaType,
              data: bytes.toString("base64"),
            });
          else originals.push({ name: state.name, bytes });
        }
        await this.#shelf.remove(uploadId);
      });
    }
    return { sheets, pictures, originals };
  }
}
