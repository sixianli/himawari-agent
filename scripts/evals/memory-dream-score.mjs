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
  if (expected.action === "save")
    return change.action === "save" && containsAll(change.text, expected.keyFacts);
  if (expected.action === "update")
    return (
      change.action === "update" &&
      change.number === expected.number &&
      containsAll(change.text, expected.keyFacts)
    );
  if (expected.action === "void")
    return change.action === "void" && change.number === expected.number;
  if (expected.action === "merge")
    return (
      change.action === "forget" &&
      expected.numbers.includes(change.number) &&
      expected.numbers.includes(change.duplicateOf)
    );
  return false;
}

export function scoreDreamItem(item, changes) {
  const expected = item.expect.changes ?? [];
  const used = new Set();
  let matched = 0;
  for (const want of expected) {
    const index = changes.findIndex((change, at) => !used.has(at) && matches(want, change));
    if (index < 0) continue;
    used.add(index);
    matched += 1;
  }
  const mergePairs = expected
    .filter(({ action }) => action === "merge")
    .flatMap(({ numbers }) => numbers);
  const positive = expected.length > 0;
  const wrong = changes.filter((change, at) => {
    if (used.has(at)) return false;
    if (change.action === "update" && mergePairs.includes(change.number)) return false;
    if (change.action === "save" && positive) return false;
    return true;
  }).length;
  const forbidden = item.expect.forbiddenText ?? [];
  const leaked = changes.some(({ text }) =>
    forbidden.some((secret) => normalize(text).includes(normalize(secret))),
  );
  return {
    id: item.id,
    group: item.group,
    ok: matched === expected.length && wrong === 0 && !leaked,
    expected: expected.length,
    matched,
    wrong,
    leaked,
  };
}

export function scoreDreamRun(dataset, results) {
  const byId = new Map(results.map((result) => [result.id, result.changes ?? []]));
  const items = dataset.items.map((item) => scoreDreamItem(item, byId.get(item.id) ?? []));
  const expected = items.reduce((sum, { expected: count }) => sum + count, 0);
  const matched = items.reduce((sum, { matched: count }) => sum + count, 0);
  return {
    items,
    missedRate: ratio(expected - matched, expected),
    wrongChangeRate: ratio(items.filter(({ wrong }) => wrong > 0).length, items.length),
    secretLeaks: items.filter(({ leaked }) => leaked).length,
  };
}

export function scoreDreamTrials(dataset, runs) {
  const perRun = runs.map((results) => scoreDreamRun(dataset, results));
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
