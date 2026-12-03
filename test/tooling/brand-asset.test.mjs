import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { restingGrowth, seedsAt } from "../../scripts/brand/brand-seeds.ts";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

it("[UI-2] keeps the v4 brand asset at the same seed positions as the seed math", async () => {
  const asset = await readFile(
    path.join(repositoryRoot, "assets/brand/himawari/v4/logo-sunflower-disc.svg"),
    "utf8",
  );
  const circles = [...asset.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map(
    ([, cx, cy, r]) => ({ cx: Number(cx), cy: Number(cy), r: Number(r) }),
  );
  const seeds = seedsAt(restingGrowth())
    .filter((seed) => seed.r > 0)
    .map(({ cx, cy, r }) => ({ cx, cy, r }));
  expect(circles).toEqual(seeds);
});
