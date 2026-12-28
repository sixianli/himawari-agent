import { type InferSchema, integer, machineString, object } from "./validation.ts";

const peerBindingSchema = object({
  agentServiceInstanceId: machineString,
  agentServiceBootId: machineString,
  workerInstanceId: machineString,
  workerBootId: machineString,
  deploymentId: machineString,
  authorityEpoch: integer(1),
  fencingToken: integer(1),
});

export type ExecutionAdmissionPeerBinding = InferSchema<typeof peerBindingSchema>;
