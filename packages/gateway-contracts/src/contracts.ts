export const DATA_CLASSIFICATIONS = ["private", "restricted"] as const;
export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];
