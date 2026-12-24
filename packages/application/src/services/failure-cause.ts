const INTERNAL_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/u;

export function failureCause(error: unknown): string {
  if (!(error instanceof Error)) return "UNKNOWN_THROWN_VALUE";
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  return (INTERNAL_CODE.exec(error.message) ?? INTERNAL_CODE.exec(code))?.[0] ?? error.name;
}
