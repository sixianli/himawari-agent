import {
  THREAD_GATEWAY_SCHEMA_VERSION,
  type ThreadGatewayQuery,
  type ThreadOnlineComputer,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
import { ProductThreadGatewayAdapter } from "../src/services/product-thread-gateway-adapter.js";

const NOW = "2026-12-22T01:00:00.000Z";
const OPENED = "thread:online:1";
const COMPUTER: ThreadOnlineComputer = {
  putAway: true,
  onlyTheseSites: ["data.example.com"],
  files: [],
  traffic: null,
  back: [],
  left: [],
};

const gateway = new ProductThreadGatewayAdapter({
  clock: { now: () => NOW },
  backgroundWork: {
    onlineComputer: async (subthreadId: string) => (subthreadId === OPENED ? COMPUTER : undefined),
  },
} as unknown as ConstructorParameters<typeof ProductThreadGatewayAdapter>[0]);

const read = (subthreadId: string) =>
  gateway.query({
    authentication: {
      subjectId: "owner-1",
      ownerId: "owner-1",
      deviceId: "device-1",
      authenticatedAt: NOW,
      authenticationRef: "session-1",
    },
    query: threadGatewayMessageSchema.parse({
      schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
      kind: "query",
      type: "thread.online_computer",
      messageId: "message-1",
      correlationId: "correlation-1",
      causationId: null,
      scope: { ownerId: "owner-1", agentId: "agent-1" },
      authority: { deploymentId: "deployment-1", authorityEpoch: 1, fencingToken: 1 },
      actor: { actorType: "owner", actorId: "owner-1" },
      payload: { subthreadId },
    }) as ThreadGatewayQuery,
  });

describe("[ADR-0376] the App reads what an online computer did", () => {
  it("hands over the record of that computer", async () => {
    expect(await read(OPENED)).toMatchObject({
      type: "thread.online_computer_snapshot",
      payload: { subthreadId: OPENED, computer: COMPUTER, generatedAt: NOW },
    });
  });

  it("REVERSE: says it is not there when that conversation had no online computer", async () => {
    await expect(read("thread:other")).rejects.toMatchObject({ code: "PORT_NOT_FOUND" });
  });
});
