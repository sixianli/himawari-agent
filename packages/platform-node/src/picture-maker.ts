import type { PictureMakerConfiguration } from "@himawari-agent/application";

export const PICTURE_MAKER_ERROR_CODES = Object.freeze({
  REFUSED: "PICTURE_REFUSED",
  TIMEOUT: "PICTURE_TIMEOUT",
  BUSY: "PICTURE_MAKER_BUSY",
  FAILED: "PICTURE_MAKER_FAILED",
  UNRECOGNIZED: "PICTURE_RESPONSE_UNRECOGNIZED",
} as const);

export type PictureMakerErrorCode =
  (typeof PICTURE_MAKER_ERROR_CODES)[keyof typeof PICTURE_MAKER_ERROR_CODES];

export class PictureMakerError extends Error {
  readonly code: PictureMakerErrorCode;
  readonly upstreamStatus: number | undefined;

  constructor(code: PictureMakerErrorCode, upstreamStatus?: number) {
    super(code);
    this.name = "PictureMakerError";
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export interface PictureMaker {
  redraw(input: {
    readonly picture: Uint8Array;
    readonly mediaType: "image/png" | "image/webp";
    readonly prompt: string;
    readonly signal?: AbortSignal;
  }): Promise<Uint8Array>;
}

export interface ImagesApiPictureMakerOptions {
  readonly configuration: PictureMakerConfiguration;
  readonly key: () => Promise<string>;
  readonly fetch?: typeof fetch;
}

const REFUSAL = "content_policy_violation";

function refusal(body: string): boolean {
  try {
    return (JSON.parse(body) as { error?: { code?: unknown } }).error?.code === REFUSAL;
  } catch {
    return false;
  }
}

function pictureIn(body: string): Uint8Array {
  let encoded: unknown;
  try {
    encoded = (JSON.parse(body) as { data?: { b64_json?: unknown }[] }).data?.[0]?.b64_json;
  } catch {
    encoded = undefined;
  }
  if (typeof encoded !== "string" || encoded === "")
    throw new PictureMakerError(PICTURE_MAKER_ERROR_CODES.UNRECOGNIZED);
  return new Uint8Array(Buffer.from(encoded, "base64"));
}

export class ImagesApiPictureMaker implements PictureMaker {
  readonly #options: ImagesApiPictureMakerOptions;

  constructor(options: ImagesApiPictureMakerOptions) {
    this.#options = options;
  }

  async redraw(input: Parameters<PictureMaker["redraw"]>[0]): Promise<Uint8Array> {
    const { baseUrl, model, size, timeoutMs } = this.#options.configuration;
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", input.prompt);
    form.set("size", size);
    form.set("n", "1");
    form.set("output_format", "webp");
    form.set(
      "image",
      new Blob([new Uint8Array(input.picture)], { type: input.mediaType }),
      "picture",
    );
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    let status: number;
    let body: string;
    try {
      const response = await (this.#options.fetch ?? fetch)(
        `${baseUrl.replace(/\/+$/u, "")}/images/edits`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${await this.#options.key()}` },
          body: form,
          redirect: "error",
          signal,
        },
      );
      status = response.status;
      body = await response.text();
    } catch (error) {
      if (input.signal?.aborted) throw error;
      throw new PictureMakerError(
        deadline.aborted ? PICTURE_MAKER_ERROR_CODES.TIMEOUT : PICTURE_MAKER_ERROR_CODES.FAILED,
      );
    }
    if (status === 200) return pictureIn(body);
    if (status === 400 && refusal(body))
      throw new PictureMakerError(PICTURE_MAKER_ERROR_CODES.REFUSED, status);
    throw new PictureMakerError(
      status === 429 ? PICTURE_MAKER_ERROR_CODES.BUSY : PICTURE_MAKER_ERROR_CODES.FAILED,
      status,
    );
  }
}
