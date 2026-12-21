import type { DeveloperSizeSample } from "@himawari-agent/application/developer-metrics";
import type { ModelRequestPart } from "@himawari-agent/application/model-usage";

const ENOUGH_SAMPLES = 8;
const TOO_ALIKE = 1e-4;
const WIDEST_RATIO = 4;

export interface PartScales {
  readonly definitions: number;
  readonly other: number;
}

export function isToolDefinition(part: ModelRequestPart): boolean {
  return part.section === "tools" || part.kind === "tool";
}

function fitted(samples: readonly DeveloperSizeSample[]): PartScales | null {
  if (samples.length < ENOUGH_SAMPLES) return null;
  let dd = 0;
  let oo = 0;
  let cross = 0;
  let dInput = 0;
  let oInput = 0;
  let input = 0;
  let weight = 0;
  for (const { definitionWeight: d, otherWeight: o, inputTokens } of samples) {
    dd += d * d;
    oo += o * o;
    cross += d * o;
    dInput += d * inputTokens;
    oInput += o * inputTokens;
    input += inputTokens;
    weight += d + o;
  }
  const determinant = dd * oo - cross * cross;
  if (!(determinant > TOO_ALIKE * dd * oo)) return null;
  const definitions = (dInput * oo - oInput * cross) / determinant;
  const other = (oInput * dd - dInput * cross) / determinant;
  const overall = input / weight;
  const believable = (scale: number) =>
    scale > overall / WIDEST_RATIO && scale < overall * WIDEST_RATIO;
  return believable(definitions) && believable(other) ? { definitions, other } : null;
}

export function partScales(
  parts: readonly ModelRequestPart[],
  inputTokens: number | null,
  samples: readonly DeveloperSizeSample[],
): PartScales {
  const sum = (definitions: boolean) =>
    parts
      .filter((part) => isToolDefinition(part) === definitions)
      .reduce((total, part) => total + part.weight, 0);
  const definitionWeight = sum(true);
  const otherWeight = sum(false);
  if (!inputTokens || definitionWeight + otherWeight === 0) return { definitions: 1, other: 1 };
  const own = fitted(samples) ?? { definitions: 1, other: 1 };
  const correction = inputTokens / (definitionWeight * own.definitions + otherWeight * own.other);
  return { definitions: own.definitions * correction, other: own.other * correction };
}
