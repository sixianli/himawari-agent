import type { DeveloperScreenName } from "@himawari-agent/gateway-contracts";

export const NOT_BUILT_YET: ReadonlySet<DeveloperScreenName> = new Set<DeveloperScreenName>([
  "cache",
  "miss",
  "misscall",
  "context",
  "tools",
  "server",
  "model",
  "evals",
  "suite",
  "feature",
  "quality",
  "version",
  "money",
]);
