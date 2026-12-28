import {
  createAgentId,
  createOwnerId,
  createRunId,
  createSessionId,
  createThreadId,
  createTriggerId,
} from "@himawari-agent/domain";

export const RUN_IDENTITIES = Object.freeze({
  ownerId: createOwnerId("owner-agent-service"),
  agentId: createAgentId("agent-agent-service"),
  sessionId: createSessionId("session-agent-service"),
  threadId: createThreadId("thread-agent-service"),
  runId: createRunId("run-agent-service"),
  triggerId: createTriggerId("trigger-agent-service"),
});
