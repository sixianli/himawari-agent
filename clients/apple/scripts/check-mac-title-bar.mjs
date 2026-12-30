import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const HEIGHT_FILE = "title-bar-height.txt";
const CHAT_SHOT = /^chat-.+\.png$/u;
const SIGNATURE_BYTES = 8;
const CHANNELS = { 2: 3, 6: 4 };
const SEEN_DIFFERENCE = 6;
const SHARE_OF_THE_WINDOW = 0.4;
const SAME_PLACE = 2;

export function readPng(bytes) {
  const data = [];
  let header;
  for (let at = SIGNATURE_BYTES; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR")
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        channels: CHANNELS[body[9]],
        interlaced: body[12] !== 0,
      };
    if (kind === "IDAT") data.push(body);
    at += length + 12;
  }
  if (!header?.channels || header.interlaced || ![8, 16].includes(header.depth))
    throw new Error("MAC_TITLE_BAR_PNG_UNKNOWN");
  const step = header.depth / 8;
  const size = header.channels * step;
  const stride = header.width * size;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * header.height);
  for (let y = 0; y < header.height; y += 1) {
    const from = y * (stride + 1);
    const filter = raw[from];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= size ? pixels[y * stride + x - size] : 0;
      const above = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = y > 0 && x >= size ? pixels[(y - 1) * stride + x - size] : 0;
      pixels[y * stride + x] = raw[from + 1 + x] + predicted(filter, left, above, corner);
    }
  }
  return {
    width: header.width,
    height: header.height,
    differ: (x, one, other) => {
      let sum = 0;
      for (let channel = 0; channel < 3; channel += 1)
        sum += Math.abs(
          pixels[one * stride + x * size + channel * step] -
            pixels[other * stride + x * size + channel * step],
        );
      return sum >= SEEN_DIFFERENCE;
    },
  };
}

function predicted(filter, left, above, corner) {
  if (filter === 1) return left;
  if (filter === 2) return above;
  if (filter === 3) return (left + above) >> 1;
  if (filter !== 4) return 0;
  const guess = left + above - corner;
  const [toLeft, toAbove, toCorner] = [left, above, corner].map((near) => Math.abs(guess - near));
  if (toLeft <= toAbove && toLeft <= toCorner) return left;
  return toAbove <= toCorner ? above : corner;
}

function longestLine(picture, row) {
  let best = { from: 0, length: 0 };
  let length = 0;
  for (let x = 0; x < picture.width; x += 1) {
    length = picture.differ(x, row, row - 1) ? length + 1 : 0;
    if (length > best.length) best = { from: x - length + 1, length };
  }
  return best;
}

export function titleBarProblem(picture, height) {
  const edge = longestLine(picture, height - 1);
  if (edge.length < picture.width * SHARE_OF_THE_WINDOW)
    return `标题栏底边不在第 ${height} 行：那一行最长的线只有 ${edge.length} 像素，窗口宽 ${picture.width}`;
  const lower = longestLine(picture, 2 * height - 1);
  const twice =
    Math.abs(lower.from - edge.from) <= SAME_PLACE &&
    Math.abs(lower.length - edge.length) <= SAME_PLACE;
  return twice ? `标题栏画了两条底边：第 ${height} 行和第 ${2 * height} 行` : null;
}

export function wrongTitleBars(folder) {
  const height = Number(readFileSync(path.join(folder, HEIGHT_FILE), "utf8"));
  if (!Number.isInteger(height) || height < 2) throw new Error("MAC_TITLE_BAR_HEIGHT_UNKNOWN");
  const shots = readdirSync(folder)
    .filter((name) => CHAT_SHOT.test(name))
    .sort();
  if (shots.length === 0) throw new Error("MAC_TITLE_BAR_NO_SHOTS");
  const wrong = shots.flatMap((name) => {
    const problem = titleBarProblem(readPng(readFileSync(path.join(folder, name))), height);
    return problem ? [{ name, problem }] : [];
  });
  return { shots, wrong };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { shots, wrong } = wrongTitleBars(process.argv[2]);
  for (const { name, problem } of wrong) console.error(`MAC_TITLE_BAR_WRONG ${name}: ${problem}`);
  if (wrong.length > 0) process.exitCode = 1;
  else console.log(`MAC_TITLE_BAR_PASSED shots=${shots.length}`);
}
