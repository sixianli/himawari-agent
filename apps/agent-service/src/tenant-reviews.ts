import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ProductionOwed } from "./production-owed.js";
import type { ProductionQuietHours } from "./production-quiet-hours.js";
import { ProductionReviews } from "./production-reviews.js";
import type { TenantContext, ThreadId } from "./tenant-runtime-parts.js";

export interface ReviewsNeeds {
  readonly mainThreadOf: { read: () => Promise<ThreadId | undefined> };
  readonly quietHours: ProductionQuietHours;
  readonly owed: ProductionOwed;
}

export function startReviews(
  tenant: TenantContext,
  { mainThreadOf, quietHours, owed }: ReviewsNeeds,
) {
  const {
    configuration,
    repository,
    payloads,
    protector,
    clock,
    ownerTimeZone,
    errorOutput,
    lifecycle,
  } = tenant;
  const reviews = new ProductionReviews({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    store: {
      create: (input) => repository.mainThreadReviews().create(input),
      listDue: (input) => repository.mainThreadReviews().listDue(input),
      listOpen: (input) => repository.mainThreadReviews().listOpen(input),
      readLapsed: (input) => repository.mainThreadReviews().readLapsed(input),
      read: (input) => repository.mainThreadReviews().read(input),
      change: (input) => repository.mainThreadReviews().change(input),
    },
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
    mainThread: mainThreadOf,
    rules: async () => (await quietHours.read()).rules.map(({ summary }) => summary),
    owed,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "reviews.failed",
        code: stableErrorCode(error),
      }),
  });
  lifecycle.register({
    name: "reviews",
    stopAccepting: () => reviews.stop(),
    close: () => undefined,
  });
  return reviews;
}
