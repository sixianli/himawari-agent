import { storedClassification } from "@himawari-agent/domain";
import type { DataClassification } from "../ports/common.js";

export {
  isDataClassification,
  sameClassification,
  storedClassification,
} from "@himawari-agent/domain";

const MODEL_VISIBLE: readonly DataClassification[] = Object.freeze([
  "public",
  "private",
  "sensitive",
]);

export function modelVisibleCeiling(): DataClassification {
  return "sensitive";
}

export function modelVisibleClassifications(): readonly DataClassification[] {
  return MODEL_VISIBLE;
}

export function isModelVisible(classification: string): boolean {
  return (MODEL_VISIBLE as readonly string[]).includes(classification);
}

export function classificationRank(classification: DataClassification): number {
  return storedClassification(classification) === "restricted" ? 1 : 0;
}

export function highestClassification(
  floor: DataClassification,
  values: Iterable<DataClassification>,
): DataClassification {
  let highest = storedClassification(floor);
  for (const value of values) {
    const stored = storedClassification(value);
    if (classificationRank(stored) > classificationRank(highest)) highest = stored;
  }
  return highest;
}
