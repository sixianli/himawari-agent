import type { LivePicture } from "./picture-glance.js";

export interface CoveredArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CallPicture extends LivePicture {
  readonly takenAtMs: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly orientation: "up" | "down" | "left" | "right";
  readonly shows: "camera" | "screen";
  readonly covered: readonly CoveredArea[];
  readonly words?: string;
}
