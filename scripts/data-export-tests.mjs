export const DATA_EXPORT_TESTS = [
  "test/integration/data-export.test.ts",
  "test/integration/data-export-rules.test.ts",
  "test/integration/data-export-external-proposals.test.ts",
  "test/integration/data-export-retrieval.test.ts",
  "test/integration/data-cli.test.ts",
  "test/integration/data-export-jobs.test.ts",
  "test/integration/data-export-perception.test.ts",
  "test/integration/data-pack.test.ts",
];
export const DATA_EXPORT_FIXTURE = "test/integration/data-export-fixture.ts";

export function filesThatMigrateFromScratch(read) {
  return [...DATA_EXPORT_TESTS, DATA_EXPORT_FIXTURE].filter((file) =>
    /\bapplyMigrations\s*\(/u.test(read(file)),
  );
}

export function failureLine({ fullName, duration, failureMessages = [] }) {
  const seconds = Number.isFinite(duration) ? `${(duration / 1000).toFixed(1)} 秒` : "没有耗时";
  const reason = failureMessages[0]?.split("\n")[0] ?? "没有原因";
  return `DATA_EXPORT_FAILED ${fullName}（${seconds}）${reason}`;
}
