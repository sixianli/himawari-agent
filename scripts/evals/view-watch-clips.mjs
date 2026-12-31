import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

export const PICTURES_A_SECOND = 4;
const SIZE = "640:360";
const run = promisify(execFile);

export async function secondsOfPictures(item, videos) {
  const directory = await mkdtemp(path.join(tmpdir(), "view-watch-"));
  const blank = `color=c=gray:s=${SIZE.replace(":", "x")}:r=${PICTURES_A_SECOND}`;
  const source = item.blank
    ? ["-f", "lavfi", "-i", blank]
    : ["-ss", String(item.startSeconds), "-i", `${videos}${item.recording}_360p.mp4`];
  try {
    await run("ffmpeg", [
      ...["-nostdin", "-v", "error"],
      ...source,
      ...["-t", String(item.seconds), "-an"],
      ...["-vf", `fps=${PICTURES_A_SECOND},scale=${SIZE}`, "-q:v", "4"],
      path.join(directory, "%04d.jpg"),
    ]);
    const pictures = await Promise.all(
      (await readdir(directory)).toSorted().map(async (name) => ({
        mimeType: "image/jpeg",
        data: (await readFile(path.join(directory, name))).toString("base64"),
      })),
    );
    return Array.from({ length: Math.floor(pictures.length / PICTURES_A_SECOND) }, (_, second) =>
      pictures.slice(second * PICTURES_A_SECOND, (second + 1) * PICTURES_A_SECOND),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
}
