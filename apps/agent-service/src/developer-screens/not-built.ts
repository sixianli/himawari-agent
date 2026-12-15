import type { DeveloperScreenName } from "@himawari-agent/gateway-contracts";

export const NOT_BUILT_YET: ReadonlySet<DeveloperScreenName> = new Set<DeveloperScreenName>([
  "server",
  "model",
  "evals",
  "suite",
  "feature",
  "version",
]);
