const STORED = Object.freeze({
  public: "private",
  private: "private",
  sensitive: "private",
  restricted: "restricted",
} as const);

type KnownClassification = keyof typeof STORED;

export type RecordedClassification = KnownClassification;

export type StoredClassification = (typeof STORED)[KnownClassification];

function known(value: string): value is KnownClassification {
  return Object.hasOwn(STORED, value);
}

export function isDataClassification(value: unknown): value is KnownClassification {
  return typeof value === "string" && known(value);
}

export function isStoredClassification(value: unknown): value is StoredClassification {
  return value === "private" || value === "restricted";
}

export function storedClassification(value: string): StoredClassification {
  if (!known(value)) throw new TypeError("DATA_CLASSIFICATION_UNKNOWN");
  return STORED[value];
}

export function sameClassification(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  if (left === null || left === undefined || right === null || right === undefined)
    return left === right;
  return known(left) && known(right) && STORED[left] === STORED[right];
}

export function classificationRank(value: string): number {
  return storedClassification(value) === "restricted" ? 1 : 0;
}

export function highestClassification(
  floor: string,
  values: Iterable<string>,
): StoredClassification {
  let highest = storedClassification(floor);
  for (const value of values)
    if (classificationRank(value) > classificationRank(highest))
      highest = storedClassification(value);
  return highest;
}

export function storedValuesAtMost(ceiling: string): readonly KnownClassification[] {
  return (Object.keys(STORED) as KnownClassification[]).filter(
    (value) => classificationRank(value) <= classificationRank(ceiling),
  );
}
