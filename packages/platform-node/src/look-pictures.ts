import { Worker } from "node:worker_threads";
import type { LookFrame, LookShape } from "./look-cutting.js";

export type { LookFrame } from "./look-cutting.js";

export interface LookPlace {
  readonly shape: LookShape;
  readonly frame: LookFrame;
}

export type LookWork =
  | { readonly kind: "thing"; readonly bytes: Uint8Array }
  | { readonly kind: "drawn"; readonly bytes: Uint8Array; readonly calm?: LookPlace };

interface Pictured {
  readonly bytes: Uint8Array;
  readonly seen: Uint8Array;
}

export interface Thing extends Pictured {
  readonly kind: "thing";
  readonly backdrop: string;
}

export interface Drawn extends Pictured {
  readonly kind: "drawn";
  readonly place: LookPlace;
}

type Problem = { readonly kind: "problem"; readonly code: string };

export type LookWorkAnswer = Thing | Drawn | Problem;

const WORK_TIMEOUT_MS = 30_000;

export class LookPictureError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "LookPictureError";
    this.code = code;
  }
}

let before: Promise<unknown> = Promise.resolve();

function work(job: LookWork): Promise<Thing | Drawn> {
  const mine = before.then(() => workNow(job));
  before = mine.catch(() => undefined);
  return mine;
}

async function workNow(job: LookWork): Promise<Thing | Drawn> {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(new URL(`./look-cutting-worker.${extension}`, import.meta.url), {
    workerData: job,
    resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = await new Promise<LookWorkAnswer>((resolve) => {
      const failed = (code: string) => resolve({ kind: "problem", code });
      timer = setTimeout(() => failed("LOOK_PICTURE_TIMEOUT"), WORK_TIMEOUT_MS);
      worker.once("message", resolve);
      worker.once("error", () => failed("LOOK_PICTURE_UNREADABLE"));
      worker.once("exit", () => failed("LOOK_PICTURE_UNREADABLE"));
    });
    if (answer.kind === "problem") throw new LookPictureError(answer.code);
    return answer;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export async function readyToDraw(bytes: Uint8Array): Promise<Thing> {
  return (await work({ kind: "thing", bytes })) as Thing;
}

export async function cutDrawn(bytes: Uint8Array, calm?: LookPlace): Promise<Drawn> {
  return (await work({ kind: "drawn", bytes, ...(calm ? { calm } : {}) })) as Drawn;
}
