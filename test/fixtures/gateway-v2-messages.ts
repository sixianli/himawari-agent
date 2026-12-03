import {
  type GatewayV2Command,
  type GatewayV2Query,
  gatewayV2MessageSchema,
} from "@himawari-agent/gateway-contracts";

export interface GatewayV2Caller {
  readonly ownerId: string;
  readonly agentId: string;
  readonly actorId: string;
  readonly deploymentId: string;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
}

function id(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}

function base(caller: GatewayV2Caller, kind: "command" | "query", type: string) {
  return {
    schemaVersion: "gateway.v2" as const,
    kind,
    type,
    messageId: id("message"),
    correlationId: id("correlation"),
    causationId: null,
    dataClassification: "private" as const,
    risk: "low" as const,
    authorizationRef: null,
    scope: { ownerId: caller.ownerId, agentId: caller.agentId },
    authority: {
      deploymentId: caller.deploymentId,
      authorityEpoch: caller.authorityEpoch,
      fencingToken: caller.fencingToken,
    },
    actor: { actorType: "owner" as const, actorId: caller.actorId },
  };
}

export function queryMessage(
  caller: GatewayV2Caller,
  type: GatewayV2Query["type"],
  payload: unknown,
): GatewayV2Query {
  const parsed = gatewayV2MessageSchema.parse({ ...base(caller, "query", type), payload });
  if (parsed.kind !== "query") throw new Error("GATEWAY_V2_QUERY_INVALID");
  return parsed;
}

export function commandMessage(
  caller: GatewayV2Caller,
  type: GatewayV2Command["type"],
  payload: unknown,
  options: {
    readonly risk?: "low" | "medium" | "high" | "critical";
    readonly authorizationRef?: string;
    readonly idempotencyKey?: string;
  } = {},
): GatewayV2Command {
  const parsed = gatewayV2MessageSchema.parse({
    ...base(caller, "command", type),
    risk: options.risk ?? "low",
    authorizationRef: options.authorizationRef ?? null,
    idempotencyKey: options.idempotencyKey ?? id("idempotency"),
    payload,
  });
  if (parsed.kind !== "command") throw new Error("GATEWAY_V2_COMMAND_INVALID");
  return parsed;
}
