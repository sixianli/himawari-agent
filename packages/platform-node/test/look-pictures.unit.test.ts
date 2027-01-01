import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { cutDrawn, readyToDraw } from "../src/look-pictures.js";

const fox = (kind: string) =>
  readFileSync(new URL(`./fixtures/looks/fox-${kind}.webp`, import.meta.url));

describe("look pictures away from the service's own thread", () => {
  it("cuts a drawing and keeps the next one in the same frame", async () => {
    const calm = await cutDrawn(fox("idle"));
    const hold = await cutDrawn(fox("hold"), calm.place);
    expect(hold.place.frame).toEqual(calm.place.frame);
    expect(await sharp(hold.bytes).metadata()).toMatchObject({ format: "webp", hasAlpha: true });
    expect(await sharp(hold.seen).metadata()).toMatchObject({ format: "jpeg", width: 640 });
  });

  it("says why a picture cannot be used", async () => {
    await expect(cutDrawn(new TextEncoder().encode("not a picture"))).rejects.toMatchObject({
      code: "LOOK_PICTURE_UNREADABLE",
    });
    const calm = await cutDrawn(fox("idle"));
    await expect(
      cutDrawn(fox("hold"), {
        ...calm.place,
        shape: { ...calm.place.shape, centerX: calm.place.shape.centerX + 0.2 },
      }),
    ).rejects.toMatchObject({ code: "LOOK_MOVED" });
  });

  it("puts the thing on a flat backdrop unlike itself", async () => {
    const cup = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><circle cx="150" cy="100" r="90" fill="#2a62d0"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    const ready = await readyToDraw(cup);
    expect(ready.backdrop).not.toContain("blue");
    expect(await sharp(ready.bytes).metadata()).toMatchObject({ format: "png", width: 1024 });
    expect(await sharp(ready.seen).metadata()).toMatchObject({ format: "jpeg", width: 720 });
  });
});
