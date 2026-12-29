import { stat, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClockPort, ProductConfiguration } from "@himawari-agent/application";
import type { GatewayV2Query, GatewayV2Snapshot } from "@himawari-agent/gateway-contracts";
import type { MemoryBackgroundDetail } from "./production-memory-background-status.js";

export const PRODUCTION_SERVER_STATUS_OPERATIONS = Object.freeze(["server.status.read"] as const);

export interface ServerStatusHealthPort {
  authenticatedSnapshot(authenticated: boolean): {
    readonly live: boolean;
    readonly ready: boolean;
    readonly status: "healthy" | "degraded" | "not_ready" | "not_live";
    readonly dependencies: readonly {
      readonly name: string;
      readonly required: boolean;
      readonly status: "healthy" | "degraded" | "blocked" | "unavailable";
      readonly reasonCode: string | null;
      readonly since?: string | null;
      readonly alertedAt?: string | null;
      readonly affected?: readonly string[];
    }[];
  };
}

export interface ServerDeployment {
  readonly name: string;
  readonly installedAt: string | null;
}

export interface ServerHost {
  readonly cpuCores: number;
  readonly cpuUsedPercent: number;
  readonly loadAverage: number;
  readonly memoryTotalBytes: number;
  readonly memoryAvailableBytes: number;
  readonly uptimeSeconds: number;
  readonly serviceStartedAt: string;
}

export interface ServerDisk {
  readonly availableBytes: number;
  readonly totalBytes: number;
}

export interface ProductionServerStatusControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly health: ServerStatusHealthPort;
  readonly clock: ClockPort;
  readonly deployment: () => Promise<ServerDeployment | null>;
  readonly disk: () => Promise<ServerDisk | null>;
  readonly host: () => Promise<ServerHost>;
  readonly checkDependencies?: () => Promise<void>;
  readonly memoryBackground?: () => Promise<MemoryBackgroundDetail | null>;
}

const RELEASE_DIRECTORY = /^\d{4}-\d{2}-\d{2}-[0-9a-z]{3,40}$/u;

export function releaseDirectoryOf(file: string): { directory: string; name: string } | null {
  const parts = path.resolve(file).split(path.sep);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const name = parts[index] ?? "";
    if (RELEASE_DIRECTORY.test(name))
      return { directory: parts.slice(0, index + 1).join(path.sep) || path.sep, name };
  }
  return null;
}

export async function readServerDeployment(file: string): Promise<ServerDeployment | null> {
  const found = releaseDirectoryOf(file);
  if (!found) return null;
  const info = await stat(found.directory).catch(() => null);
  const born = info && info.birthtimeMs > 0 ? new Date(info.birthtimeMs).toISOString() : null;
  return { name: found.name, installedAt: born };
}

function busyAndTotal(): { busy: number; total: number } {
  let busy = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    const all = times.user + times.nice + times.sys + times.irq + times.idle;
    busy += all - times.idle;
    total += all;
  }
  return { busy, total };
}

export async function readServerHost(
  options: { readonly sampleMs?: number; readonly now?: () => number } = {},
): Promise<ServerHost> {
  const before = busyAndTotal();
  await new Promise((resolve) => setTimeout(resolve, options.sampleMs ?? 250));
  const after = busyAndTotal();
  const elapsed = after.total - before.total;
  const used = elapsed > 0 ? ((after.busy - before.busy) / elapsed) * 100 : 0;
  const now = options.now?.() ?? Date.now();
  return {
    cpuCores: os.availableParallelism(),
    cpuUsedPercent: Math.round(Math.min(100, Math.max(0, used)) * 10) / 10,
    loadAverage: Math.round((os.loadavg()[0] ?? 0) * 100) / 100,
    memoryTotalBytes: os.totalmem(),
    memoryAvailableBytes: os.freemem(),
    uptimeSeconds: Math.floor(os.uptime()),
    serviceStartedAt: new Date(now - process.uptime() * 1_000).toISOString(),
  };
}

export async function readServerDisk(directory: string): Promise<ServerDisk | null> {
  const info = await statfs(directory).catch(() => null);
  if (!info || info.bsize <= 0 || info.blocks <= 0) return null;
  return {
    availableBytes: info.bavail * info.bsize,
    totalBytes: info.blocks * info.bsize,
  };
}

export class ProductionServerStatusControl {
  readonly #options: ProductionServerStatusControlOptions;

  constructor(options: ProductionServerStatusControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "server.status.read")
      throw new Error("SERVER_STATUS_OPERATION_NOT_INSTALLED");
    const [deployment, disk, host, , memoryBackground] = await Promise.all([
      this.#options.deployment().catch(() => null),
      this.#options.disk().catch(() => null),
      this.#options.host().catch(() => null),
      this.#options.checkDependencies?.().catch(() => undefined),
      this.#options.memoryBackground?.().catch(() => null) ?? null,
    ]);
    const snapshot = this.#options.health.authenticatedSnapshot(true);
    return {
      ...query,
      kind: "snapshot",
      type: "server.status.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload: {
        live: snapshot.live,
        ready: snapshot.ready,
        status: snapshot.status,
        dependencies: snapshot.dependencies.map((dependency) => ({
          name: dependency.name,
          required: dependency.required,
          status: dependency.status,
          reasonCode: dependency.reasonCode,
          since: dependency.since ?? null,
          alertedAt: dependency.alertedAt ?? null,
          affected: [...(dependency.affected ?? [])],
        })),
        deployment,
        disk,
        host,
        memoryBackground: memoryBackground ?? null,
        generatedAt: this.#options.clock.now(),
      },
    };
  }
}
