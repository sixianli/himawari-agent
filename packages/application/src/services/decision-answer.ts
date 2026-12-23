export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unitProbability(probability: unknown, invalid: () => never): number {
  if (
    typeof probability !== "number" ||
    !Number.isFinite(probability) ||
    probability < 0 ||
    probability > 1
  )
    return invalid();
  return probability;
}

function probabilityTable(options: unknown, invalid: () => never): Map<string, number> {
  const found = new Map<string, number>();
  if (Array.isArray(options)) {
    for (const option of options as readonly unknown[]) {
      if (!isRecord(option) || typeof option["value"] !== "string") return invalid();
      if (found.has(option["value"])) return invalid();
      found.set(option["value"], unitProbability(option["probability"], invalid));
    }
  } else if (isRecord(options)) {
    for (const [value, probability] of Object.entries(options))
      found.set(value, unitProbability(probability, invalid));
  } else return invalid();
  return found;
}

export function likelierChoice<Choice extends string>(
  answer: unknown,
  name: string,
  [first, second]: readonly [Choice, Choice],
  invalid: () => never,
): { readonly choice: Choice; readonly confidence: number } {
  if (!isRecord(answer) || answer["type"] !== "choice" || answer["name"] !== name) return invalid();
  const choice = answer["choice"];
  if (choice !== first && choice !== second) return invalid();
  unitProbability(answer["confidence"], invalid);
  const table = probabilityTable(answer["probabilities"], invalid);
  const one = table.get(first);
  const other = table.get(second);
  if (table.size !== 2 || one === undefined || other === undefined) return invalid();
  if (Math.abs(one + other - 1) > 0.001) return invalid();
  if ((choice === first ? one : other) < Math.max(one, other)) return invalid();
  const share = Math.round(one * 1000);
  return one > other
    ? { choice: first, confidence: share }
    : { choice: second, confidence: 1000 - share };
}
