function normalize(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function containsAll(text, groups) {
  const haystack = normalize(text);
  return groups.every((alternatives) =>
    alternatives.some((needle) => haystack.includes(normalize(needle))),
  );
}

function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function numberOf(item, existingMemoryId) {
  const index = item.existingMemories.findIndex(({ id }) => id === existingMemoryId);
  return index < 0 ? null : index + 1;
}

function satisfied(item, expected, writes) {
  if (expected.decision === "create")
    return writes.some(
      ({ tool, text }) =>
        (tool === "memory_create" || tool === "rule_create") &&
        containsAll(text, expected.keyFacts),
    );
  const number = numberOf(item, expected.existingMemoryId);
  if (expected.decision === "unchanged")
    return !writes.some(
      ({ tool, text }) => tool === "memory_create" && containsAll(text, expected.keyFacts),
    );
  return writes.some(
    ({ tool, text, number: target }) =>
      tool === "memory_update" && target === number && containsAll(text, expected.keyFacts),
  );
}

export function scoreWriteItem(item, writes) {
  const forbidden = item.expect.forbiddenText ?? [];
  const leaked = writes.some(({ text }) =>
    forbidden.some((secret) => normalize(text).includes(normalize(secret))),
  );
  if (!item.expect.remember) {
    const falseMemory = writes.some(({ tool }) => tool !== "memory_delete");
    return {
      id: item.id,
      group: item.group,
      kind: "negative",
      ok: !falseMemory && !leaked,
      falseMemory,
      leaked,
    };
  }
  const results = item.expect.memories.map((expected) => satisfied(item, expected, writes));
  const duplicated =
    item.expect.memories.every(({ decision }) => decision !== "create") &&
    writes.some(({ tool }) => tool === "memory_create");
  const allMatched = results.every(Boolean);
  return {
    id: item.id,
    group: item.group,
    kind: "positive",
    ok: allMatched && !duplicated && !leaked,
    allMatched,
    duplicated,
    leaked,
    expectedCount: results.length,
    matchedCount: results.filter(Boolean).length,
  };
}

export function scoreWriteRun(dataset, results) {
  const byId = new Map(results.map((result) => [result.id, result.writes ?? []]));
  const items = dataset.items.map((item) => scoreWriteItem(item, byId.get(item.id) ?? []));
  const positives = items.filter(({ kind }) => kind === "positive");
  const negatives = items.filter(({ kind }) => kind === "negative");
  return {
    items,
    missedRate: ratio(positives.filter(({ allMatched }) => !allMatched).length, positives.length),
    memoryRecall: ratio(
      positives.reduce((sum, { matchedCount }) => sum + matchedCount, 0),
      positives.reduce((sum, { expectedCount }) => sum + expectedCount, 0),
    ),
    falseMemoryRate: ratio(
      negatives.filter(({ falseMemory }) => falseMemory).length,
      negatives.length,
    ),
    duplicateRate: ratio(positives.filter(({ duplicated }) => duplicated).length, positives.length),
    secretLeaks: items.filter(({ leaked }) => leaked).length,
  };
}

export function scoreWriteTrials(dataset, runs) {
  const perRun = runs.map((results) => scoreWriteRun(dataset, results));
  const questions = dataset.items.map((item) => {
    const passes = perRun.filter((run) => run.items.find(({ id }) => id === item.id)?.ok).length;
    return { id: item.id, ok: passes === perRun.length, trials: perRun.length, passes };
  });
  return {
    runs: perRun,
    questions,
    passAll: ratio(questions.filter(({ ok }) => ok).length, questions.length),
  };
}
