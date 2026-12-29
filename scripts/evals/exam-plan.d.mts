export function namedExam(options: {
  readonly candidates: object;
  readonly suites: readonly object[];
  readonly named: object;
}): { readonly exams: readonly Record<string, string>[]; readonly notes: readonly string[] };
