import type { DeveloperSizeSample } from "@himawari-agent/application/developer-metrics";
import type { ModelRequestPart } from "@himawari-agent/application/model-usage";
import { describe, expect, it } from "vitest";
import { partScales } from "../src/developer-screens/part-sizes.js";

const part = (section: ModelRequestPart["section"], kind: string, weight: number) =>
  ({ section, kind, name: kind, weight, digest: `${section}-${kind}-${weight}` }) as const;

const sample = (
  definitionWeight: number,
  otherWeight: number,
  definitions: number,
  other: number,
): DeveloperSizeSample => ({
  provider: "magpie",
  model: "claude",
  definitionWeight,
  otherWeight,
  inputTokens: definitionWeight * definitions + otherWeight * other,
});

const VARIED = Array.from({ length: 12 }, (_, index) =>
  sample(1_000 + 400 * (index % 4), 2_000 + 900 * index, 1.6, 0.8),
);

const total = (parts: readonly ModelRequestPart[], scales: ReturnType<typeof partScales>): number =>
  parts.reduce(
    (sum, { section, kind, weight }) =>
      sum + weight * (section === "tools" || kind === "tool" ? scales.definitions : scales.other),
    0,
  );

describe("[ADR-0360] how many tokens each part of a request takes", () => {
  it("learns from this model's own receipts that tool definitions cost more per character, and still adds up to the receipt", () => {
    const parts = [part("tools", "tool", 1_500), part("history", "owner", 4_000)];
    const scales = partScales(parts, 1_500 * 1.6 + 4_000 * 0.8, VARIED);
    expect(scales.definitions).toBeCloseTo(1.6, 3);
    expect(scales.other).toBeCloseTo(0.8, 3);
    expect(total(parts, scales)).toBeCloseTo(5_600, 3);
  });

  it("counts a definition appended later in the conversation at the same scale as the opening list", () => {
    const parts = [
      part("tools", "tool", 1_000),
      part("steps", "tool", 500),
      part("history", "owner", 4_000),
    ];
    const scales = partScales(parts, 1_500 * 1.6 + 4_000 * 0.8, VARIED);
    expect(scales.definitions).toBeCloseTo(1.6, 3);
    expect(total(parts, scales)).toBeCloseTo(5_600, 3);
  });

  it("REVERSE: with too few receipts, receipts that all look alike, or a fit that is not believable, both kinds share one scale", () => {
    const parts = [part("tools", "tool", 1_000), part("history", "owner", 3_000)];
    const alike = Array.from({ length: 12 }, () => sample(1_000, 3_000, 1.6, 0.8));
    const absurd = VARIED.map((entry) => ({
      ...entry,
      inputTokens: entry.definitionWeight * 0.001 + entry.otherWeight,
    }));
    for (const samples of [VARIED.slice(0, 3), alike, absurd]) {
      const scales = partScales(parts, 2_000, samples);
      expect(scales.definitions).toBeCloseTo(0.5, 6);
      expect(scales.other).toBeCloseTo(0.5, 6);
    }
    expect(partScales(parts, null, VARIED)).toEqual({ definitions: 1, other: 1 });
  });
});
