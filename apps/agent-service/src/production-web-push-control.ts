import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  type WebPushStorePort,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";

export const PRODUCTION_WEB_PUSH_OPERATIONS = Object.freeze([
  "push.status.read",
  "push.kind.set",
] as const);

export interface ProductionWebPushControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly store: WebPushStorePort;
  readonly clock: ClockPort;
}

export class ProductionWebPushControl {
  readonly #options: ProductionWebPushControlOptions;

  constructor(options: ProductionWebPushControlOptions) {
    this.#options = options;
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "push.status.read") throw new Error("WEB_PUSH_OPERATION_NOT_INSTALLED");
    const kinds = await this.#options.store.readKinds(this.#scope());
    return {
      ...query,
      kind: "snapshot",
      type: "push.status.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        kinds: [...kinds],
        generatedAt: this.#options.clock.now(),
      },
    };
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { ownerId, agentId } = this.#scope();
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== ownerId ||
      command.scope.agentId !== agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "WEB_PUSH_OWNER_REQUIRED");
    if (command.type !== "push.kind.set") throw new Error("WEB_PUSH_OPERATION_NOT_INSTALLED");
    const saved = await this.#options.store.setKind({
      ownerId,
      agentId,
      kind: command.payload.kind,
      enabled: command.payload.enabled,
      now: this.#options.clock.now(),
    });
    return { resultRef: `web-push-kinds:${saved.length}`, replayed: false };
  }
}
