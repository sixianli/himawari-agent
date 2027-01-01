import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dispatcher, fetch, type Response } from "undici";
import { maskedPublicFetchUrl, validatePublicFetchUrl } from "./exa-public-search.js";
import { PICTURE_SIGNATURE_BYTES, type PictureKind, pictureKind } from "./picture-signature.js";

const firstBytesBudgetMs = 8000;
const downloadBudgetMs = 60_000;
const redirectLimit = 10;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const signInStatuses = new Set([401, 403]);
const addressDenied = "WEB_EGRESS_ADDRESS_DENIED";
const requestHeaders = {
  accept: "image/jpeg,image/png,image/webp,image/gif,*/*;q=0.5",
  "user-agent": "Mozilla/5.0 (compatible; Himawari)",
};

export interface WebPicture extends PictureKind {
  readonly url: string;
  readonly name: string;
  readonly file: string;
  readonly bytes: number;
  discard(): Promise<void>;
}

export type WebPictureAnswer =
  | { readonly status: "not_picture" }
  | { readonly status: "address_denied" }
  | { readonly status: "sign_in_needed" }
  | { readonly status: "too_large"; readonly maximumBytes: number }
  | { readonly status: "interrupted" }
  | { readonly status: "picture"; readonly picture: WebPicture };

export interface WebPictureReadOptions {
  readonly maximumBytes: number;
  readonly signal?: AbortSignal;
  readonly onPicture?: () => void;
}

export interface WebPictureReader {
  read(url: string, options: WebPictureReadOptions): Promise<WebPictureAnswer>;
}

function deniedAddress(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if ((cause as { readonly code?: unknown }).code === addressDenied) return true;
  return false;
}

const securely = (url: string) => url.replace(/^http:/u, "https:");

function nextAddress(location: string, from: string): string | "address_denied" | "not_picture" {
  const next = URL.canParse(location, from) ? new URL(location, from) : null;
  if (!next || !/^https?:$/u.test(next.protocol)) return "not_picture";
  try {
    return securely(validatePublicFetchUrl(next.href));
  } catch {
    return "address_denied";
  }
}

type Opened =
  | { readonly url: string; readonly response: Response }
  | "address_denied"
  | "sign_in_needed"
  | "not_picture";

function pictureName(url: string, extension: string): string {
  const last = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
  let readable = last;
  try {
    readable = decodeURIComponent(last);
  } catch {
    readable = last;
  }
  const stem = readable.replace(/\.[a-z0-9]{1,5}$/iu, "").slice(0, 80);
  return `${stem || "picture"}.${extension}`;
}

export class PublicWebPictureReader implements WebPictureReader {
  readonly #dispatcher: Dispatcher;

  constructor(options: { readonly dispatcher: Dispatcher }) {
    this.#dispatcher = options.dispatcher;
  }

  async read(
    url: string,
    { maximumBytes, signal, onPicture }: WebPictureReadOptions,
  ): Promise<WebPictureAnswer> {
    const stop = new AbortController();
    const bounded = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const firstBytes = setTimeout(() => stop.abort(), firstBytesBudgetMs);
    let download: NodeJS.Timeout | undefined;
    let found = false;
    try {
      const opened = await this.#open(url, bounded);
      if (typeof opened === "string") return { status: opened };
      const chunks = opened.response.body?.[Symbol.asyncIterator]();
      let head = Buffer.alloc(0);
      while (chunks && head.byteLength < PICTURE_SIGNATURE_BYTES) {
        const next = await chunks.next();
        if (next.done) break;
        head = Buffer.concat([head, next.value as Uint8Array]);
      }
      clearTimeout(firstBytes);
      const kind = pictureKind(head);
      if (!kind || !chunks) return { status: "not_picture" };
      found = true;
      onPicture?.();
      if (Number(opened.response.headers.get("content-length") ?? 0) > maximumBytes)
        return { status: "too_large", maximumBytes };
      download = setTimeout(() => stop.abort(), downloadBudgetMs);
      return await this.#keep(opened.url, kind, head, chunks, maximumBytes);
    } catch (error) {
      signal?.throwIfAborted();
      if (deniedAddress(error)) return { status: "address_denied" };
      return { status: found ? "interrupted" : "not_picture" };
    } finally {
      clearTimeout(firstBytes);
      clearTimeout(download);
      stop.abort();
    }
  }

  async #open(url: string, signal: AbortSignal): Promise<Opened> {
    let address = securely(maskedPublicFetchUrl(url));
    for (let hop = 0; hop <= redirectLimit; hop += 1) {
      const response = await fetch(address, {
        dispatcher: this.#dispatcher,
        signal,
        redirect: "manual",
        credentials: "omit",
        headers: requestHeaders,
      });
      const location = redirectStatuses.has(response.status)
        ? response.headers.get("location")
        : null;
      if (location === null) {
        if (signInStatuses.has(response.status)) return "sign_in_needed";
        return response.status === 200 ? { url: address, response } : "not_picture";
      }
      await response.body?.cancel().catch(() => undefined);
      const next = nextAddress(location, address);
      if (next === "address_denied" || next === "not_picture") return next;
      address = next;
    }
    return "not_picture";
  }

  async #keep(
    url: string,
    kind: PictureKind,
    head: Uint8Array,
    rest: AsyncIterator<unknown>,
    maximumBytes: number,
  ): Promise<WebPictureAnswer> {
    const directory = await mkdtemp(path.join(tmpdir(), "himawari-web-picture-"));
    const discard = () => rm(directory, { recursive: true, force: true });
    try {
      const file = path.join(directory, "original");
      const handle = await open(file, "wx", 0o600);
      let bytes = 0;
      try {
        for (let chunk: Uint8Array | null = head; chunk; ) {
          bytes += chunk.byteLength;
          if (bytes > maximumBytes) {
            await discard();
            return { status: "too_large", maximumBytes };
          }
          await handle.appendFile(chunk);
          const next: IteratorResult<unknown> = await rest.next();
          chunk = next.done ? null : (next.value as Uint8Array);
        }
      } finally {
        await handle.close();
      }
      return {
        status: "picture",
        picture: { ...kind, url, name: pictureName(url, kind.extension), file, bytes, discard },
      };
    } catch (error) {
      await discard();
      throw error;
    }
  }
}
