import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import type { PictureLook, PictureTone, PictureWork } from "./app-picture.js";

const DRAWN_SIDES = [256, 192, 128, 96];
const DRAWN_BYTES_MAXIMUM = 128 * 1024;
const LOOK_SIDE = 96;
const GRID_SIDE = 24;
const SAMPLES = 4;
const SOLID_ALPHA = 250;
const EDGE_ALPHA = 64;
const CLEAR_SHARE_MINIMUM = 0.08;
const ONE_TONE_SHARE = 0.98;
const GREY_SPREAD_MAXIMUM = 40;
const DARK_MAXIMUM = 90;
const LIGHT_MINIMUM = 200;
const TILE_CORNER = 0.225;

function drawTile({ data, type }: PictureWork, side: number) {
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><clipPath id="tile"><rect width="${side}" height="${side}" rx="${side * TILE_CORNER}"/></clipPath><g clip-path="url(#tile)"><image width="${side}" height="${side}" href="data:${type};base64,${data}"/></g></svg>`,
  ).render();
}

function isTile(pixels: Uint8Array): boolean {
  for (let at = 3; at < pixels.length; at += 4) if ((pixels[at] ?? 0) < SOLID_ALPHA) return false;
  return true;
}

function draw({ data, type }: PictureWork, side: number, paint?: "black" | "white") {
  const level = paint === "white" ? 1 : 0;
  const row = `0 0 0 0 ${level}`;
  const filter =
    paint === undefined
      ? ""
      : `<filter id="paint" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1"><feColorMatrix values="${row} ${row} ${row} 0 0 0 1 0"/></filter>`;
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">${filter}<g${paint === undefined ? "" : ' filter="url(#paint)"'}><image width="${side}" height="${side}" href="data:${type};base64,${data}"/></g></svg>`,
  ).render();
}

function toneOf(pixels: Uint8Array): PictureTone {
  let solid = 0;
  let clear = 0;
  let dark = 0;
  let light = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3] ?? 0;
    if (alpha < EDGE_ALPHA) clear += 1;
    if (alpha < SOLID_ALPHA) continue;
    solid += 1;
    const channels = pixels.subarray(at, at + 3);
    const [least, most] = [Math.min(...channels), Math.max(...channels)];
    if (most - least > GREY_SPREAD_MAXIMUM) continue;
    if (most <= DARK_MAXIMUM) dark += 1;
    if (least >= LIGHT_MINIMUM) light += 1;
  }
  if (solid === 0 || clear / (pixels.length / 4) < CLEAR_SHARE_MINIMUM) return null;
  if (dark / solid >= ONE_TONE_SHARE) return "dark";
  return light / solid >= ONE_TONE_SHARE ? "light" : null;
}

function gridOf(pixels: Uint8Array): readonly number[] | undefined {
  let [left, top, right, bottom] = [LOOK_SIDE, LOOK_SIDE, -1, -1];
  for (let y = 0; y < LOOK_SIDE; y += 1)
    for (let x = 0; x < LOOK_SIDE; x += 1) {
      if ((pixels[(y * LOOK_SIDE + x) * 4 + 3] ?? 0) <= EDGE_ALPHA) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  if (right < left) return undefined;
  const span = Math.max(right - left, bottom - top) + 1;
  const startX = (left + right + 1 - span) / 2;
  const startY = (top + bottom + 1 - span) / 2;
  const step = span / (GRID_SIDE * SAMPLES);
  const grid = new Array<number>(GRID_SIDE * GRID_SIDE * 4).fill(0);
  for (let row = 0; row < GRID_SIDE * SAMPLES; row += 1)
    for (let column = 0; column < GRID_SIDE * SAMPLES; column += 1) {
      const x = Math.floor(startX + (column + 0.5) * step);
      const y = Math.floor(startY + (row + 0.5) * step);
      if (x < 0 || y < 0 || x >= LOOK_SIDE || y >= LOOK_SIDE) continue;
      const cell = (Math.floor(row / SAMPLES) * GRID_SIDE + Math.floor(column / SAMPLES)) * 4;
      for (let channel = 0; channel < 4; channel += 1)
        grid[cell + channel] =
          (grid[cell + channel] ?? 0) +
          (pixels[(y * LOOK_SIDE + x) * 4 + channel] ?? 0) / (255 * SAMPLES * SAMPLES);
    }
  return grid;
}

if (parentPort) {
  const work = workerData as PictureWork;
  await initWasm(
    await readFile(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm")),
  );
  const { pixels } = draw(work, LOOK_SIDE);
  const grid = gridOf(pixels);
  if (grid) {
    const tone = toneOf(pixels);
    const tile = isTile(pixels);
    const uri = (paint?: "black" | "white") => {
      let png = Buffer.alloc(0);
      for (const side of DRAWN_SIDES) {
        png = Buffer.from((tile ? drawTile(work, side) : draw(work, side, paint)).asPng());
        if (png.length <= DRAWN_BYTES_MAXIMUM) break;
      }
      return `data:image/png;base64,${png.toString("base64")}`;
    };
    parentPort.postMessage({
      grid,
      tone,
      tile,
      drawn: uri(),
      opposite: tone === null ? null : uri(tone === "dark" ? "white" : "black"),
    } satisfies PictureLook);
  }
}
