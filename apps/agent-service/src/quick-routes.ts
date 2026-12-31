const QUICK = "-fast";

interface Listed {
  readonly ref: string;
}

export function otherRouteOf(modelRef: string, listed: readonly Listed[]): string | undefined {
  const other = modelRef.endsWith(QUICK) ? modelRef.slice(0, -QUICK.length) : `${modelRef}${QUICK}`;
  return listed.some(({ ref }) => ref === other) ? other : undefined;
}

export function routeWhenStuck(
  modelRef: string,
  listed: readonly Listed[],
  planIsTight: boolean,
): string | undefined {
  const other = otherRouteOf(modelRef, listed);
  return planIsTight && other?.endsWith(QUICK) ? modelRef : other;
}

export function quickestRouteOf(modelRef: string, listed: readonly Listed[]): string {
  return modelRef.endsWith(QUICK) ? modelRef : (otherRouteOf(modelRef, listed) ?? modelRef);
}

export function firstRouteInCalls(
  modelRef: string,
  listed: readonly Listed[],
  fastWhileRoomLeft: { state(): { readonly on: boolean } } | undefined,
): string | undefined {
  if (fastWhileRoomLeft?.state().on !== false) return undefined;
  const fast = quickestRouteOf(modelRef, listed);
  return fast === modelRef ? undefined : fast;
}
