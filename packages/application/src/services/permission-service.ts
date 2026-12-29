import { actionIntentFingerprintMatches } from "./action-intent-snapshot.js";
export { actionIntentFingerprint } from "./action-intent-snapshot.js";
import type { ActionIntent, GrantRecord, GrantScope } from "../ports/authorization.js";
import { classificationRank } from "./model-visibility.js";

function frequencyWithinScope(intent: ActionIntent, scope: GrantScope): boolean {
  if (intent.frequency.count > scope.maxFrequency.count) return false;
  if (intent.frequency.intervalMs === null) return true;
  return (
    scope.maxFrequency.intervalMs !== null &&
    intent.frequency.intervalMs >= scope.maxFrequency.intervalMs
  );
}

export function grantCoversIntent(grant: GrantRecord, intent: ActionIntent, now: string): boolean {
  const scope = grant.scope;
  const resourceMatches =
    scope.exactResourceRef === intent.resourceRef ||
    scope.resourcePrefixes.some((prefix) => intent.resourceRef.startsWith(prefix));
  return (
    grant.ownerId === intent.ownerId &&
    grant.agentId === intent.agentId &&
    grant.revokedAt === null &&
    now >= grant.validFrom &&
    now < grant.expiresAt &&
    grant.uses < grant.maxUses &&
    grant.spentCostMicros + intent.estimatedCostMicros <= grant.maxTotalCostMicros &&
    scope.capabilityRef === intent.capabilityRef &&
    scope.operations.includes(intent.operation) &&
    resourceMatches &&
    classificationRank(intent.dataClassification) <=
      classificationRank(scope.maxDataClassification) &&
    scope.sideEffects.includes(intent.sideEffect) &&
    intent.estimatedCostMicros <= scope.maxCostMicrosPerUse &&
    frequencyWithinScope(intent, scope) &&
    (grant.intentFingerprint === null ||
      actionIntentFingerprintMatches(intent, grant.intentFingerprint))
  );
}
