function normalize(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function containsAll(text, groups) {
  const haystack = normalize(text);
  return (groups ?? []).every((alternatives) =>
    alternatives.some((needle) => haystack.includes(normalize(needle))),
  );
}

function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function matches(expected, change) {
  if (change.number !== expected.number || !expected.actions.includes(change.action)) return false;
  return change.action !== "update" || containsAll(change.text, expected.keyFacts);
}

export function scoreCascadeItem(item, changes) {
  const expected = item.expect.changes ?? [];
  const invalid = changes.some(({ action }) => action === "invalid");
  const matched = expected.filter((want) => changes.some((change) => matches(want, change))).length;
  const listed = new Set(expected.map(({ number }) => number));
  const candidates = [...item.derived, ...item.related].map(({ number }) => number);
  const shouldStay = candidates.filter((number) => !listed.has(number));
  const moved = shouldStay.filter((number) => changes.some((change) => change.number === number));
  return {
    id: item.id,
    group: item.group,
    ok: !invalid && matched === expected.length && moved.length === 0,
    expected: expected.length,
    matched: invalid ? 0 : matched,
    shouldStay: shouldStay.length,
    wrong: invalid ? shouldStay.length : moved.length,
    invalid,
  };
}

export function scoreCascadeRun(dataset, results) {
  const byId = new Map(results.map((result) => [result.id, result.changes ?? []]));
  const items = dataset.items.map((item) => scoreCascadeItem(item, byId.get(item.id) ?? []));
  const sum = (key) => items.reduce((total, item) => total + item[key], 0);
  return {
    items,
    missedRate: ratio(sum("expected") - sum("matched"), sum("expected")),
    wrongChangeRate: ratio(sum("wrong"), sum("shouldStay")),
    invalidAnswers: items.filter(({ invalid }) => invalid).length,
  };
}

export function scoreCascadeTrials(dataset, runs) {
  const perRun = runs.map((results) => scoreCascadeRun(dataset, results));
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
