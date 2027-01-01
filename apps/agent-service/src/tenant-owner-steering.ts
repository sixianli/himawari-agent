import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { CALL_PICTURE_ORIGIN, type ContextExternalContent } from "./context-external-content.js";
import type { LiveCalls } from "./live-calls.js";
import { ownerHeardWithinMs } from "./production-inbox-composition.js";
import { ProductionOwnerSteering } from "./production-owner-steering.js";
import type { ProductionSkills } from "./production-skill-composition.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface OwnerSteeringNeeds {
  readonly skills: ProductionSkills;
  readonly liveCalls: LiveCalls;
  readonly externalContent: ContextExternalContent;
}

export function createOwnerSteering(
  tenant: TenantContext,
  { skills, liveCalls, externalContent }: OwnerSteeringNeeds,
) {
  const { configuration, repository, payloads, protector, clock, errorOutput } = tenant;
  const heardWithinMs = ownerHeardWithinMs(configuration);
  const steering = new ProductionOwnerSteering({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    threads: repository.threadRepository(),
    payloads,
    protector,
    readCarried: (input) => repository.threadRepository().readCarriedOwnerWords(input),
    ...(heardWithinMs === undefined
      ? {}
      : {
          hearing: {
            receipts: repository.threadRepository(),
            withinMs: heardWithinMs,
            now: () => clock.now(),
            onLate: ({ runId, waitedMs }) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "owner_words.heard_late",
                runId,
                waitedMs,
              }),
            onFailure: (error) =>
              writeServiceDiagnostic(errorOutput, {
                component: "agent-service",
                event: "owner_words.receipt_failed",
                code: stableErrorCode(error),
              }),
          },
        }),
    skills: skills.tools,
    pictureSaidWith: async (runId, messageIds) => {
      const picture = await liveCalls.pictureSaidWith(runId, messageIds);
      if (picture) await externalContent.mark(runId as never, CALL_PICTURE_ORIGIN);
      return picture;
    },
  });
  return { steering, heardWithinMs };
}
