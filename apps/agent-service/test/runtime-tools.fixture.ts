import { createHash } from "node:crypto";
import type {
  PayloadRecord,
  RunPayloadArtifact,
  RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  createApplicationServiceIdentityFactory,
  fixedTimeZone,
} from "@himawari-agent/application";
import { storedClassification } from "@himawari-agent/application/runtime-port";
import { createBeefRestaurantFixture, createV02Fixture } from "@himawari-agent/testing";
import { vi } from "vitest";
import {
  ProductionRuntimeTools,
  type ProductionRuntimeToolsOptions,
} from "../src/production-runtime-tools.js";
import { outboundContentGate } from "./outbound-content.fixture.js";

export const identities = createBeefRestaurantFixture();
const deploymentId = createV02Fixture().scope.authority.deploymentId;
const leaseId = createApplicationServiceIdentityFactory().createAuthorityLease({
  ownerId: identities.owner.id,
  agentId: identities.agent.id,
  leaseId: "lease:tools",
  holderId: "holder:tools",
}).id;
export const now = "2026-09-06T00:00:00.000Z";
export const invocation = {
  runId: identities.runs.recommendation.id,
  toolCallId: "call:tools",
  capabilityRef: "capability:tools",
  capabilityHandleRef: "handle:tools",
  arguments: { inputRef: "input:tools" },
  dataClassification: "private",
} satisfies RuntimeToolInvocation;
export function runtimeToolFixture() {
  const peer = {
    agentServiceInstanceId: "agent-instance",
    agentServiceBootId: "agent-boot",
    workerInstanceId: "worker-instance",
    workerBootId: "worker-boot",
    deploymentId,
    authorityEpoch: 1,
    fencingToken: 1,
  };
  const authority = {
    ...peer,
    product: { deploymentId: peer.deploymentId, authorityEpoch: 1, fencingToken: 1 },
    lease: { leaseId: leaseId, fencingToken: 1 },
  };
  const payloads = new Map<string, PayloadRecord>();
  const artifacts = new Map<string, RunPayloadArtifact>();
  let sequence = 0;
  const options: ProductionRuntimeToolsOptions = {
    timeZone: fixedTimeZone("UTC"),
    outboundContent: outboundContentGate(),
    ownerId: identities.owner.id,
    agentId: identities.agent.id,
    peer: () => peer,
    authority: () => authority,
    assertRunActive: vi.fn(async () => {}),
    artifacts: {
      lookup: async (input) => artifacts.get(input.operationKey),
      commit: async (input) => {
        const existing = artifacts.get(input.operationKey);
        if (existing) {
          if (
            existing.contentDigest !== input.payload.contentDigest ||
            existing.contentType !== input.payload.contentType ||
            existing.dataClassification !== input.payload.dataClassification
          ) {
            throw new Error(
              "Run Payload artifact operation identity conflicts with its existing receipt",
            );
          }
          return { ref: existing.payloadRef, artifact: existing, replayed: true };
        }
        const artifact: RunPayloadArtifact = {
          ...input,
          ownerId: identities.owner.id,
          agentId: identities.agent.id,
          payloadRef: input.payload.ref,
          contentDigest: input.payload.contentDigest,
          contentType: input.payload.contentType,
          dataClassification: storedClassification(input.payload.dataClassification),
          createdAt: now,
        };
        artifacts.set(input.operationKey, artifact);
        payloads.set(input.payload.ref, input.payload);
        return { ref: input.payload.ref, artifact, replayed: false };
      },
      appendConversation: async () => {
        throw new Error("RUNTIME_TOOLS_FIXTURE_KEEPS_NO_CONVERSATION");
      },
      readConversation: async () => {
        throw new Error("RUNTIME_TOOLS_FIXTURE_KEEPS_NO_CONVERSATION");
      },
      conversationHead: async () => undefined,
    },
    payloads: { get: async (ref) => payloads.get(ref) },
    protector: {
      protect: async (input) => ({
        ...input,
        ciphertext: input.plaintext,
        encryption: { algorithm: "test", keyRef: "test" },
        contentDigest: createHash("sha256").update(input.plaintext).digest("hex"),
      }),
      unprotect: async ({ payload }) => payload.ciphertext,
    },
    clock: { now: () => now },
    ids: { next: (scope) => `${scope}:${++sequence}` },
  };
  return {
    options,
    artifacts,
    payloads,
    tool: () => new ProductionRuntimeTools(options),
  };
}
