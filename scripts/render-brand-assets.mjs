import { mkdirSync, writeFileSync } from "node:fs";
import { restingGrowth, seedsAt } from "./brand/brand-seeds.ts";

function seedCircles() {
  return seedsAt(restingGrowth())
    .filter((seed) => seed.r > 0)
    .map((seed) => `  <circle cx="${seed.cx}" cy="${seed.cy}" r="${seed.r}" fill="${seed.fill}"/>`)
    .join("\n");
}

export function renderBrandSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="512" height="512">\n  <title>Himawari</title>\n  <g>\n${seedCircles()}\n  </g>\n</svg>\n`;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  mkdirSync("assets/brand/himawari/v4", { recursive: true });
  writeFileSync("assets/brand/himawari/v4/logo-sunflower-disc.svg", renderBrandSvg());
}
