import { parentPort, workerData } from "node:worker_threads";
import {
  assertSamePlace,
  cutFromBackdrop,
  farthestBackdrop,
  frameAround,
  framedPicture,
  LookCutError,
  onBackdrop,
  readPicture,
  shapeOf,
  toLookAt,
} from "./look-cutting.ts";
import type { LookWork, LookWorkAnswer } from "./look-pictures.js";

async function answer(work: LookWork): Promise<LookWorkAnswer> {
  const picture = await readPicture(work.bytes);
  if (work.kind === "thing") {
    const backdrop = farthestBackdrop(picture);
    const bytes = await onBackdrop(picture, backdrop.color);
    return { kind: "thing", backdrop: backdrop.name, bytes, seen: await toLookAt(bytes) };
  }
  const cut = cutFromBackdrop(picture);
  const shape = shapeOf(cut);
  if (work.calm) assertSamePlace(work.calm.shape, shape);
  const frame = work.calm?.frame ?? frameAround(cut);
  return {
    kind: "drawn",
    bytes: await framedPicture(cut, frame),
    seen: await toLookAt(work.bytes),
    place: { shape, frame },
  };
}

answer(workerData as LookWork).then(
  (done) => parentPort?.postMessage(done),
  (error: unknown) =>
    parentPort?.postMessage({
      kind: "problem",
      code: error instanceof LookCutError ? error.code : "LOOK_PICTURE_UNREADABLE",
    } satisfies LookWorkAnswer),
);
