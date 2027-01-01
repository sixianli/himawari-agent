import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  assertSamePlace,
  cutFromBackdrop,
  farthestBackdrop,
  frameAround,
  framedPicture,
  LOOK_PICTURE_SIDE,
  onBackdrop,
  readPicture,
  shapeOf,
} from "../src/look-cutting.js";

const fox = (kind: string) =>
  readFileSync(new URL(`./fixtures/looks/fox-${kind}.webp`, import.meta.url));

const drawing = (backdrop: string, shape: string) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="${backdrop}"/>${shape}</svg>`,
    ),
  )
    .png()
    .toBuffer();

async function seen(bytes: Uint8Array) {
  const { data } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  return data;
}

describe("cutting a drawn look out of its flat backdrop", () => {
  it("leaves no backdrop color on the fur of a real drawing", async () => {
    const cut = cutFromBackdrop(await readPicture(fox("idle")));
    const pixels = await seen(await framedPicture(cut, frameAround(cut)));
    let shown = 0;
    let blue = 0;
    for (let at = 0; at < pixels.length; at += 4) {
      if ((pixels[at + 3] as number) < 128) continue;
      shown += 1;
      if ((pixels[at + 2] as number) - (pixels[at] as number) > 60) blue += 1;
    }
    expect(shown / (pixels.length / 4)).toBeGreaterThan(0.25);
    expect(blue / shown).toBeLessThan(0.002);
  });

  it("keeps every picture of one look at the same size and place", async () => {
    const calm = cutFromBackdrop(await readPicture(fox("idle")));
    for (const kind of ["hold", "cheer"]) {
      const other = cutFromBackdrop(await readPicture(fox(kind)));
      expect(() => assertSamePlace(shapeOf(calm), shapeOf(other))).not.toThrow();
      const framed = await framedPicture(other, frameAround(calm));
      expect(await sharp(framed).metadata()).toMatchObject({
        format: "webp",
        width: LOOK_PICTURE_SIDE,
        height: LOOK_PICTURE_SIDE,
        hasAlpha: true,
      });
    }
  });

  it("keeps a part inside the body that has the backdrop's color", async () => {
    const cut = cutFromBackdrop(
      await readPicture(
        await drawing(
          "#2d6edc",
          '<circle cx="320" cy="320" r="200" fill="#ffcc00"/><circle cx="320" cy="320" r="40" fill="#2d6edc"/>',
        ),
      ),
    );
    const middle = (512 * 1024 + 512) * 4;
    expect(cut.pixels[middle + 3]).toBe(255);
    expect(cut.pixels[3]).toBe(0);
  });

  it("drops specks beside the body", async () => {
    const cut = cutFromBackdrop(
      await readPicture(
        await drawing(
          "#2d6edc",
          '<circle cx="320" cy="320" r="200" fill="#ffcc00"/><circle cx="60" cy="560" r="8" fill="#ffffff"/>',
        ),
      ),
    );
    expect(cut.pixels[(896 * 1024 + 96) * 4 + 3]).toBe(0);
  });

  it("refuses a backdrop that is not flat, an empty picture, a full one and a moved body", async () => {
    const cut = async (backdrop: string, shape: string) =>
      cutFromBackdrop(await readPicture(await drawing(backdrop, shape)));
    await expect(
      cut(
        "#2d6edc",
        '<rect width="20" height="20" fill="#ffffff"/><circle cx="320" cy="320" r="200"/>',
      ),
    ).rejects.toThrow("LOOK_BACKDROP_UNEVEN");
    await expect(cut("#2d6edc", "")).rejects.toThrow("LOOK_NOTHING_THERE");
    await expect(
      cut("#2d6edc", '<rect x="5" y="33" width="630" height="602" fill="#ffcc00"/>'),
    ).rejects.toThrow("LOOK_");
    const calm = shapeOf(await cut("#2d6edc", '<circle cx="320" cy="320" r="150" fill="#fc0"/>'));
    const aside = shapeOf(await cut("#2d6edc", '<circle cx="420" cy="320" r="150" fill="#fc0"/>'));
    expect(() => assertSamePlace(calm, aside)).toThrow("LOOK_MOVED");
  });

  it("picks the backdrop that the thing has least of", async () => {
    const thing = async (color: string) =>
      readPicture(
        await sharp(
          Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><circle cx="150" cy="100" r="90" fill="${color}"/></svg>`,
          ),
        )
          .png()
          .toBuffer(),
      );
    expect(farthestBackdrop(await thing("#2a62d0")).name).not.toContain("blue");
    expect(farthestBackdrop(await thing("#2fc055")).name).not.toContain("green");
    const flat = await seen(await onBackdrop(await thing("#ffffff"), [45, 110, 220]));
    expect([flat[0], flat[1], flat[2]]).toEqual([45, 110, 220]);
  });
});
