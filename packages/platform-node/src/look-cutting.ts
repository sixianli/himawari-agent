import sharp from "sharp";

export type Rgb = readonly [number, number, number];

export interface PixelPicture {
  readonly side: number;
  readonly pixels: Uint8ClampedArray;
}

export interface CutPicture extends PixelPicture {
  readonly backdrop: Rgb;
}

export interface LookFrame {
  readonly left: number;
  readonly top: number;
  readonly side: number;
}

export interface LookShape {
  readonly share: number;
  readonly centerX: number;
  readonly centerY: number;
}

export const LOOK_CUT_PROBLEMS = Object.freeze({
  BACKDROP_UNEVEN: "LOOK_BACKDROP_UNEVEN",
  NOTHING_THERE: "LOOK_NOTHING_THERE",
  FILLS_EVERYTHING: "LOOK_FILLS_EVERYTHING",
  MOVED: "LOOK_MOVED",
} as const);

export class LookCutError extends Error {
  readonly code: (typeof LOOK_CUT_PROBLEMS)[keyof typeof LOOK_CUT_PROBLEMS];

  constructor(code: (typeof LOOK_CUT_PROBLEMS)[keyof typeof LOOK_CUT_PROBLEMS]) {
    super(code);
    this.code = code;
    this.name = "LookCutError";
  }
}

export const LOOK_BACKDROPS = Object.freeze([
  { name: "saturated royal blue", color: [45, 110, 220] },
  { name: "saturated green", color: [40, 190, 80] },
  { name: "saturated magenta", color: [215, 45, 180] },
] as const satisfies readonly { readonly name: string; readonly color: Rgb }[]);

export const LOOK_PICTURE_SIDE = 720;
const WORK_SIDE = 1024;
const MAXIMUM_PIXELS = 40_000_000;
const CLEAR_DISTANCE = 14;
const SOLID_DISTANCE = 70;
const EVEN_SPREAD = 24;
const RIM_SHARE = 0.012;
const MIXED_RESIDUE = 40;
const SPECK_SHARE = 0.02;
const SMALLEST_SHARE = 0.05;
const LARGEST_SHARE = 0.92;
const FRAME_MARGIN = 1.06;
const MOST_MOVED = 0.07;
const MOST_RESIZED = 1.35;

const distance = (pixels: Uint8ClampedArray, at: number, color: Rgb) =>
  Math.hypot(
    (pixels[at] as number) - color[0],
    (pixels[at + 1] as number) - color[1],
    (pixels[at + 2] as number) - color[2],
  );

export async function readPicture(bytes: Uint8Array, side = WORK_SIDE): Promise<PixelPicture> {
  const { data } = await sharp(bytes, { limitInputPixels: MAXIMUM_PIXELS })
    .rotate()
    .toColorspace("srgb")
    .ensureAlpha()
    .resize(side, side, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { side, pixels: new Uint8ClampedArray(data) };
}

export function farthestBackdrop({ pixels }: PixelPicture): (typeof LOOK_BACKDROPS)[number] {
  const nearest = LOOK_BACKDROPS.map(({ color }) => {
    const distances: number[] = [];
    for (let at = 0; at < pixels.length; at += 4 * 7)
      if ((pixels[at + 3] as number) > 200) distances.push(distance(pixels, at, color));
    distances.sort((left, right) => left - right);
    return distances[Math.floor(distances.length * 0.02)] ?? 0;
  });
  return LOOK_BACKDROPS[nearest.indexOf(Math.max(...nearest))] as (typeof LOOK_BACKDROPS)[number];
}

function backdropOf({ pixels, side }: PixelPicture): Rgb {
  const corner = Math.round(side / 20);
  const channels: [number[], number[], number[]] = [[], [], []];
  for (let y = 0; y < corner; y += 1)
    for (const from of [0, side - corner])
      for (let x = from; x < from + corner; x += 1)
        for (const channel of [0, 1, 2] as const)
          channels[channel].push(pixels[(y * side + x) * 4 + channel] as number);
  const middle = channels.map((values) => {
    values.sort((left, right) => left - right);
    const at = (share: number) => values[Math.floor((values.length - 1) * share)] as number;
    if (at(0.9) - at(0.1) > EVEN_SPREAD) throw new LookCutError(LOOK_CUT_PROBLEMS.BACKDROP_UNEVEN);
    return at(0.5);
  });
  return middle as unknown as Rgb;
}

function flood(side: number, starts: readonly number[], open: (cell: number) => boolean) {
  const reached = new Uint8Array(side * side);
  const waiting: number[] = [];
  const reach = (cell: number) => {
    if (reached[cell] === 1 || !open(cell)) return;
    reached[cell] = 1;
    waiting.push(cell);
  };
  for (const start of starts) reach(start);
  let count = 0;
  for (let cell = waiting.pop(); cell !== undefined; cell = waiting.pop()) {
    count += 1;
    const x = cell % side;
    if (x > 0) reach(cell - 1);
    if (x < side - 1) reach(cell + 1);
    if (cell >= side) reach(cell - side);
    if (cell < side * (side - 1)) reach(cell + side);
  }
  return { reached, count };
}

function edgeCells(side: number): number[] {
  const cells: number[] = [];
  for (let at = 0; at < side; at += 1)
    cells.push(at, side * (side - 1) + at, at * side, at * side + side - 1);
  return cells;
}

function keepLargestPiece(pixels: Uint8ClampedArray, side: number) {
  const seen = new Uint8Array(side * side);
  const pieces: { readonly reached: Uint8Array; readonly count: number }[] = [];
  for (let cell = 0; cell < seen.length; cell += 1) {
    if (seen[cell] === 1 || (pixels[cell * 4 + 3] as number) < 128) continue;
    const piece = flood(side, [cell], (next) => (pixels[next * 4 + 3] as number) > 0);
    for (let next = 0; next < seen.length; next += 1) if (piece.reached[next] === 1) seen[next] = 1;
    pieces.push(piece);
    if (pieces.length > 400) break;
  }
  const largest = Math.max(0, ...pieces.map(({ count }) => count));
  const kept = pieces.filter(({ count }) => count >= largest * SPECK_SHARE);
  for (let cell = 0; cell < seen.length; cell += 1)
    if (!kept.some(({ reached }) => reached[cell] === 1)) pixels[cell * 4 + 3] = 0;
}

function unmix(pixels: Uint8ClampedArray, inner: Uint8ClampedArray, at: number, backdrop: Rgb) {
  let along = 0;
  let whole = 0;
  for (const channel of [0, 1, 2] as const) {
    const full = (inner[at + channel] as number) - backdrop[channel];
    along += ((pixels[at + channel] as number) - backdrop[channel]) * full;
    whole += full * full;
  }
  const part = Math.min(1, Math.max(0, along / Math.max(whole, 1)));
  const residue = Math.hypot(
    ...([0, 1, 2] as const).map(
      (channel) =>
        (pixels[at + channel] as number) -
        backdrop[channel] -
        part * ((inner[at + channel] as number) - backdrop[channel]),
    ),
  );
  if (residue > MIXED_RESIDUE) return;
  pixels[at + 3] = Math.min(pixels[at + 3] as number, part * 255);
  for (const channel of [0, 1, 2]) pixels[at + channel] = inner[at + channel] as number;
}

function takeBackdropOutOfRim(pixels: Uint8ClampedArray, side: number, backdrop: Rgb) {
  const inner = new Uint8ClampedArray(pixels);
  const reach = Math.ceil(side * RIM_SHARE);
  let solid = new Uint8Array(side * side);
  for (let cell = 0; cell < solid.length; cell += 1)
    solid[cell] = (pixels[cell * 4 + 3] as number) === 255 ? 1 : 0;
  for (let step = 0; step < reach; step += 1) {
    const shrunk = solid.slice();
    for (let cell = 0; cell < solid.length; cell += 1) {
      if (solid[cell] === 0) continue;
      const x = cell % side;
      const y = (cell - x) / side;
      if (
        (x > 0 && solid[cell - 1] === 0) ||
        (x < side - 1 && solid[cell + 1] === 0) ||
        (y > 0 && solid[cell - side] === 0) ||
        (y < side - 1 && solid[cell + side] === 0)
      )
        shrunk[cell] = 0;
    }
    solid = shrunk;
  }
  let front: number[] = [];
  for (let cell = 0; cell < solid.length; cell += 1) if (solid[cell] === 1) front.push(cell);
  while (front.length > 0) {
    const next: number[] = [];
    for (const cell of front) {
      const x = cell % side;
      for (const beside of [
        x > 0 ? cell - 1 : -1,
        x < side - 1 ? cell + 1 : -1,
        cell - side,
        cell + side < solid.length ? cell + side : -1,
      ]) {
        if (beside < 0 || solid[beside] === 1 || (pixels[beside * 4 + 3] as number) === 0) continue;
        solid[beside] = 1;
        for (const channel of [0, 1, 2])
          inner[beside * 4 + channel] = inner[cell * 4 + channel] as number;
        unmix(pixels, inner, beside * 4, backdrop);
        next.push(beside);
      }
    }
    front = next;
  }
}

export function cutFromBackdrop(picture: PixelPicture): CutPicture {
  const { side } = picture;
  const pixels = new Uint8ClampedArray(picture.pixels);
  const backdrop = backdropOf(picture);
  const away = (cell: number) => distance(picture.pixels, cell * 4, backdrop);
  const { reached } = flood(side, edgeCells(side), (cell) => away(cell) < SOLID_DISTANCE);
  for (let cell = 0; cell < reached.length; cell += 1)
    pixels[cell * 4 + 3] =
      reached[cell] === 0
        ? 255
        : ((away(cell) - CLEAR_DISTANCE) / (SOLID_DISTANCE - CLEAR_DISTANCE)) * 255;
  keepLargestPiece(pixels, side);
  takeBackdropOutOfRim(pixels, side, backdrop);
  const { share } = shapeOf({ side, pixels });
  if (share < SMALLEST_SHARE) throw new LookCutError(LOOK_CUT_PROBLEMS.NOTHING_THERE);
  if (share > LARGEST_SHARE) throw new LookCutError(LOOK_CUT_PROBLEMS.FILLS_EVERYTHING);
  return { side, pixels, backdrop };
}

export function shapeOf({ side, pixels }: PixelPicture): LookShape {
  let count = 0;
  let across = 0;
  let down = 0;
  for (let cell = 0; cell < side * side; cell += 1) {
    if ((pixels[cell * 4 + 3] as number) < 128) continue;
    count += 1;
    across += cell % side;
    down += Math.floor(cell / side);
  }
  return {
    share: count / (side * side),
    centerX: across / Math.max(count, 1) / side,
    centerY: down / Math.max(count, 1) / side,
  };
}

export function assertSamePlace(calm: LookShape, other: LookShape) {
  const grown = Math.max(other.share / calm.share, calm.share / other.share);
  const moved = Math.hypot(other.centerX - calm.centerX, other.centerY - calm.centerY);
  if (grown > MOST_RESIZED || moved > MOST_MOVED) throw new LookCutError(LOOK_CUT_PROBLEMS.MOVED);
}

export function frameAround({ side, pixels }: PixelPicture): LookFrame {
  let left = side;
  let right = 0;
  let top = side;
  let bottom = 0;
  for (let cell = 0; cell < side * side; cell += 1) {
    if ((pixels[cell * 4 + 3] as number) < 128) continue;
    const x = cell % side;
    const y = Math.floor(cell / side);
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  const square = Math.hypot(right - left, bottom - top) * FRAME_MARGIN;
  return {
    left: (left + right - square) / 2 / side,
    top: (top + bottom - square) / 2 / side,
    side: square / side,
  };
}

export async function framedPicture(
  { side, pixels }: PixelPicture,
  frame: LookFrame,
): Promise<Uint8Array> {
  const square = Math.round(frame.side * side);
  const left = Math.round(frame.left * side);
  const top = Math.round(frame.top * side);
  const canvas = new Uint8ClampedArray(square * square * 4);
  for (let y = Math.max(0, -top); y < square && y + top < side; y += 1) {
    const from = Math.max(0, left);
    const until = Math.min(side, left + square);
    if (until > from)
      canvas.set(
        pixels.subarray(((y + top) * side + from) * 4, ((y + top) * side + until) * 4),
        (y * square + from - left) * 4,
      );
  }
  const framed = await sharp(canvas, { raw: { width: square, height: square, channels: 4 } })
    .resize(LOOK_PICTURE_SIDE, LOOK_PICTURE_SIDE)
    .webp({ quality: 86, effort: 5 })
    .toBuffer();
  return new Uint8Array(framed);
}

export async function toLookAt(bytes: Uint8Array): Promise<Uint8Array> {
  const seen = await sharp(bytes, { limitInputPixels: MAXIMUM_PIXELS })
    .resize(LOOK_PICTURE_SIDE, LOOK_PICTURE_SIDE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 85 })
    .toBuffer();
  return new Uint8Array(seen);
}

export async function onBackdrop(
  { side, pixels }: PixelPicture,
  [r, g, b]: Rgb,
): Promise<Uint8Array> {
  const flat = await sharp(pixels, { raw: { width: side, height: side, channels: 4 } })
    .flatten({ background: { r, g, b } })
    .png()
    .toBuffer();
  return new Uint8Array(flat);
}
