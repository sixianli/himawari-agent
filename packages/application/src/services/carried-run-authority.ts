import type { ProductAuthorityFence, RunId } from "@himawari-agent/domain";
import { type RunArtifactKey, runArtifactKey } from "../ports/run-artifact-registry.js";

export interface CarriedRunAuthority {
  readonly runId: RunId;
  readonly from: ProductAuthorityFence;
  readonly to: ProductAuthorityFence;
}

export function carriedRunAuthorityKey(to: ProductAuthorityFence): RunArtifactKey {
  return runArtifactKey(
    "run-carried-authority",
    `${to.deploymentId}:${to.authorityEpoch}:${to.fencingToken}`,
  );
}

export function isEarlierAuthority(
  earlier: ProductAuthorityFence,
  later: ProductAuthorityFence,
): boolean {
  return (
    earlier.authorityEpoch < later.authorityEpoch ||
    (earlier.authorityEpoch === later.authorityEpoch && earlier.fencingToken < later.fencingToken)
  );
}

export function parseRunAuthority(value: unknown): ProductAuthorityFence | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { deploymentId, authorityEpoch, fencingToken } = value as Partial<ProductAuthorityFence>;
  return typeof deploymentId === "string" &&
    Number.isSafeInteger(authorityEpoch) &&
    Number.isSafeInteger(fencingToken)
    ? {
        deploymentId,
        authorityEpoch: authorityEpoch as number,
        fencingToken: fencingToken as number,
      }
    : undefined;
}

export async function readCarriedRunAuthorities(
  runId: RunId,
  current: ProductAuthorityFence,
  read: (operationKey: RunArtifactKey) => Promise<unknown>,
): Promise<readonly ProductAuthorityFence[]> {
  const carried: ProductAuthorityFence[] = [];
  let to = current;
  for (;;) {
    const record = (await read(carriedRunAuthorityKey(to))) as
      | Partial<CarriedRunAuthority>
      | undefined;
    if (record === undefined) return carried;
    const from = parseRunAuthority(record.from);
    if (record.runId !== runId || !from || !isEarlierAuthority(from, to))
      throw new Error("RUN_CARRIED_AUTHORITY_INVALID");
    carried.push(from);
    to = from;
  }
}
