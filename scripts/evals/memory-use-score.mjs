const RIGHT_SHARE = 0.75;
const ERROR_SHARE = 0.05;

export function asksForMemory({ expected }) {
  return expected.length > 0;
}

export function usedAsExpected({ set, run, id, expected, used, error }) {
  const picked = Object.entries(used)
    .filter(([, confidence]) => confidence > 0)
    .map(([memory]) => memory);
  const ok = error === null && picked.some((memory) => expected.includes(memory));
  return { set, run, id, expected, picked, ok };
}

export function useVerdict(outcomes) {
  const right = outcomes.map(usedAsExpected).filter(({ ok }) => ok).length;
  const errors = outcomes.filter(({ error }) => error !== null).length;
  return {
    right,
    needed: Math.ceil(outcomes.length * RIGHT_SHARE),
    errors,
    errorsAllowed: Math.floor(outcomes.length * ERROR_SHARE),
  };
}
