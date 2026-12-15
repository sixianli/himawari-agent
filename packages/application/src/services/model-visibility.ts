import { type RecordedClassification, storedValuesAtMost } from "@himawari-agent/domain";
import type { DataClassification } from "../ports/common.js";

export type { RecordedClassification } from "@himawari-agent/domain";
export {
  classificationRank,
  highestClassification,
  isDataClassification,
  sameClassification,
  storedClassification,
  storedValuesAtMost,
} from "@himawari-agent/domain";

export function modelVisibleCeiling(): DataClassification {
  return "private";
}

export function modelVisibleClassifications(): readonly RecordedClassification[] {
  return storedValuesAtMost(modelVisibleCeiling());
}

export function isModelVisible(classification: string): boolean {
  return (modelVisibleClassifications() as readonly string[]).includes(classification);
}
