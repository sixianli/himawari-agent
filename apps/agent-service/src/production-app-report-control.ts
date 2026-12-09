import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import {
  APP_REPORT_MAXIMUM_ENTRIES,
  type GatewayV2Command,
} from "@himawari-agent/gateway-contracts";

export const PRODUCTION_APP_REPORT_OPERATIONS = Object.freeze(["app.report.submit"] as const);

type AppReportCommand = Extract<GatewayV2Command, { type: "app.report.submit" }>;

export interface ProductionAppReportControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly metrics: Pick<DeveloperMetricsPort, "recordAppReport">;
  readonly clock: ClockPort;
}

export class ProductionAppReportControl {
  readonly #options: ProductionAppReportControlOptions;

  constructor(options: ProductionAppReportControlOptions) {
    this.#options = options;
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== this.#options.ownerId ||
      command.scope.agentId !== this.#options.agentId
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "APP_REPORT_OWNER_REQUIRED",
      );
    if (command.type !== "app.report.submit") throw new Error("APP_REPORT_OPERATION_NOT_INSTALLED");
    const { payload } = command as AppReportCommand;
    if (payload.entries.length > APP_REPORT_MAXIMUM_ENTRIES)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.INVALID_OPERATION,
        "APP_REPORT_TOO_MANY_ENTRIES",
      );
    const added = await this.#options.metrics.recordAppReport({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      receivedAt: this.#options.clock.now(),
      platform: payload.platform,
      appVersion: payload.appVersion,
      appBuild: payload.appBuild,
      osVersion: payload.osVersion,
      entries: payload.entries,
    });
    return {
      resultRef: `app-report:${command.idempotencyKey}`,
      replayed: added === 0 && payload.entries.length > 0,
    };
  }
}
