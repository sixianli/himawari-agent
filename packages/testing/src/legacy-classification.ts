import type { DataClassification } from "@himawari-agent/application";
import type { RecordedClassification } from "@himawari-agent/domain";

export function legacyClassification(value: RecordedClassification): DataClassification {
  return value as DataClassification;
}
