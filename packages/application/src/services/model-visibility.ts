import type { DataClassification } from "../ports/common.js";

export {
  classificationRank,
  highestClassification,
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
