import { type InferSchema, machineString, nullable, object } from "./validation.ts";

export const sandboxJobIdentitySchema = object({
  jobId: machineString,
  attemptId: machineString,
  invocationId: machineString,
  receiptRef: machineString,
  hostId: machineString,
  ownerId: machineString,
  agentId: machineString,
  threadId: nullable(machineString),
  runId: machineString,
  toolCallId: machineString,
});
export type SandboxJobIdentity = InferSchema<typeof sandboxJobIdentitySchema>;
