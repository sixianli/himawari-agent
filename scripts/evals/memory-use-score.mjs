export function usedAsExpected({ set, run, id, expected, used, error }) {
  const picked = Object.entries(used)
    .filter(([, confidence]) => confidence > 0)
    .map(([memory]) => memory);
  const ok =
    error === null &&
    (expected.length === 0
      ? picked.length === 0
      : picked.some((memory) => expected.includes(memory)));
  return { set, run, id, expected, picked, ok };
}
