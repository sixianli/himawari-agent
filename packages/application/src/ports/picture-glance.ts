export interface LivePicture {
  readonly mimeType: "image/jpeg";
  readonly bytes: Uint8Array;
}

export interface PictureGlanceRequest {
  readonly asked: string;
  readonly before: readonly { readonly owner: string | null; readonly reply: string | null }[];
  readonly known: readonly string[];
  readonly pictures: readonly LivePicture[];
}

export interface PictureGlanceWritten {
  readonly lead: string;
  readonly pictures: readonly LivePicture[];
  readonly tail: string;
}

export interface PictureGlance {
  readonly text: string;
  readonly cut: boolean;
  readonly costMicros: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface PictureGlancePort {
  look(
    request: PictureGlanceRequest | PictureGlanceWritten,
    signal: AbortSignal,
  ): Promise<PictureGlance>;
}

export type PictureGlanceFault =
  | "NO_PICTURE"
  | "REFUSED_TO_SEND"
  | "TIMED_OUT"
  | "CANCELLED"
  | "HTTP"
  | "BROKEN"
  | "EMPTY"
  | "COST_UNKNOWN";

export class PictureGlanceFailure extends Error {
  readonly fault: PictureGlanceFault;
  readonly status: number | null;

  constructor(fault: PictureGlanceFault, status: number | null = null) {
    super(`PICTURE_GLANCE_${fault}${status === null ? "" : `_${status}`}`);
    this.name = "PictureGlanceFailure";
    this.fault = fault;
    this.status = status;
  }
}
