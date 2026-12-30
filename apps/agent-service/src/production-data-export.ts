import path from "node:path";
import {
  ApplicationPortError,
  type ClockPort,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import type { DeviceFileDownload } from "@himawari-agent/platform-node";
import {
  DATA_EXPORT_BUSY,
  DATA_EXPORT_NOT_CANCELLABLE,
  DATA_EXPORT_NOT_FOUND,
  DataExportJobs,
  type DataExportJobsOptions,
  exportFileName,
} from "./data-pack/data-export-jobs.js";
import { openSkill } from "./data-pack/open-skill.js";
import { type DataPackComputer, NO_DATA_PACK_COMPUTER } from "./data-pack/pack-computer.js";
import { runDataPack } from "./data-pack/run-data-pack.js";

export interface ProductionDataExportJobsOptions
  extends Pick<DataExportJobsOptions, "now" | "onFinished" | "retentionMs"> {
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly agentId: ProductConfiguration["agentId"];
  readonly stateRoot: string;
  readonly databasePath: string;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
  readonly payloads: () => Pick<PayloadStorePort, "get">;
  readonly computer?: DataPackComputer;
}

export function productionDataExportJobs(options: ProductionDataExportJobsOptions): DataExportJobs {
  const { ownerId, agentId, databasePath, protector, now, onFinished, retentionMs } = options;
  const computer = options.computer ?? NO_DATA_PACK_COMPUTER;
  return new DataExportJobs({
    directory: path.join(options.stateRoot, "data", "data-exports"),
    now,
    ...(onFinished ? { onFinished } : {}),
    ...(retentionMs === undefined ? {} : { retentionMs }),
    build: ({ workDirectory, target, startedAt, signal, onProgress }) =>
      runDataPack({
        databasePath,
        ownerId,
        agentId,
        workDirectory,
        target,
        exportedAt: startedAt,
        signal,
        onProgress,
        calls: {
          unprotect: (input) => protector.unprotect(input),
          readPayload: async (ref) => {
            const payload = await options.payloads().get(ref);
            return payload
              ? {
                  contentType: payload.contentType,
                  bytes: await protector.unprotect({ ownerId, agentId, payload }),
                }
              : null;
          },
          openSkill,
          documentText: (input) => computer.documentText(input),
          copyFromComputer: (input) => computer.copyFromComputer(input),
        },
      }),
  });
}

export function deviceExportArchive(options: {
  readonly ownerId: ProductConfiguration["ownerId"];
  readonly jobs: Pick<DataExportJobs, "file">;
}) {
  return (input: {
    readonly authentication: { readonly ownerId: string };
    readonly exportId: string;
  }): DeviceFileDownload | undefined => {
    if (input.authentication.ownerId !== options.ownerId) return undefined;
    const file = options.jobs.file(input.exportId);
    return file ? { ...file, mediaType: "application/zip" } : undefined;
  };
}

export const PRODUCTION_DATA_EXPORT_OPERATIONS = Object.freeze([
  "data.export.start",
  "data.export.cancel",
  "data.export.status.read",
] as const);

export interface ProductionDataExportControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly jobs: DataExportJobs;
  readonly clock: ClockPort;
}

export class ProductionDataExportControl {
  readonly #options: ProductionDataExportControlOptions;

  constructor(options: ProductionDataExportControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "data.export.status.read")
      throw new Error("DATA_EXPORT_OPERATION_NOT_INSTALLED");
    const view = this.#options.jobs.view(query.payload.exportId);
    return {
      ...query,
      kind: "snapshot",
      type: "data.export.status.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        exportId: view.exportId,
        state: view.state,
        startedAt: view.startedAt,
        finishedAt: view.finishedAt,
        failureCode: view.failureCode,
        progress: view.progress
          ? {
              textsRead: view.progress.done,
              textsTotal: view.progress.total,
              stage: view.progress.stage,
            }
          : null,
        result:
          view.built && view.expiresAt
            ? {
                fileName: exportFileName(view.built),
                sizeBytes: view.built.sizeBytes,
                sha256: view.built.sha256,
                messages: view.built.chatMessages,
                files: view.built.files,
                actions: view.built.actions,
                memories: view.built.memories,
                rules: view.built.rules,
                withheld: view.built.withheld,
                leftOut: view.built.leftOut,
                expiresAt: view.expiresAt,
              }
            : null,
        generatedAt: this.#options.clock.now(),
      },
    };
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { ownerId, agentId } = this.#options.configuration;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== ownerId ||
      command.scope.agentId !== agentId
    )
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "DATA_EXPORT_OWNER_REQUIRED",
      );
    try {
      if (command.type === "data.export.cancel") {
        const cancelled = this.#options.jobs.cancel(command.payload.exportId);
        return { resultRef: cancelled.exportId, replayed: cancelled.replayed };
      }
      if (command.type !== "data.export.start")
        throw new Error("DATA_EXPORT_OPERATION_NOT_INSTALLED");
      const started = this.#options.jobs.start(command.idempotencyKey);
      return { resultRef: started.exportId, replayed: started.replayed };
    } catch (error) {
      if (error instanceof Error && error.message === DATA_EXPORT_NOT_FOUND)
        throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, DATA_EXPORT_NOT_FOUND);
      if (
        error instanceof Error &&
        (error.message === DATA_EXPORT_BUSY || error.message === DATA_EXPORT_NOT_CANCELLABLE)
      )
        throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, error.message);
      throw error;
    }
  }
}
