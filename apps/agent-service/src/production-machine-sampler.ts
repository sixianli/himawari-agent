import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import type {
  DeveloperMetricsPort,
  MachineSample,
} from "@himawari-agent/application/developer-metrics";
import { readServerDisk, type ServerDisk } from "./production-server-status-control.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface MachineReading {
  readonly cpuBusy: number;
  readonly cpuTotal: number;
  readonly memoryTotalBytes: number;
  readonly memoryAvailableBytes: number;
  readonly serviceMemoryBytes: number;
  readonly disk: ServerDisk | null;
  readonly databaseBytes: number | null;
  readonly network: { readonly received: number; readonly sent: number } | null;
}

export function networkTotals(
  procNetDev: string,
): { readonly received: number; readonly sent: number } | null {
  let received = 0;
  let sent = 0;
  let interfaces = 0;
  for (const line of procNetDev.split("\n")) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const name = line.slice(0, separator).trim();
    if (name === "lo" || name.length === 0) continue;
    const fields = line
      .slice(separator + 1)
      .trim()
      .split(/\s+/u)
      .map(Number);
    const inbound = fields[0];
    const outbound = fields[8];
    if (!Number.isSafeInteger(inbound) || !Number.isSafeInteger(outbound)) continue;
    received += inbound as number;
    sent += outbound as number;
    interfaces += 1;
  }
  return interfaces === 0 ? null : { received, sent };
}

async function fileBytes(file: string): Promise<number> {
  const info = await stat(file).catch(() => null);
  return info?.isFile() ? info.size : 0;
}

export async function readMachine(input: {
  readonly stateRoot: string;
  readonly databasePath: string;
}): Promise<MachineReading> {
  let cpuBusy = 0;
  let cpuTotal = 0;
  for (const { times } of os.cpus()) {
    const all = times.user + times.nice + times.sys + times.irq + times.idle;
    cpuBusy += all - times.idle;
    cpuTotal += all;
  }
  const [disk, database, network] = await Promise.all([
    readServerDisk(input.stateRoot),
    stat(input.databasePath)
      .then(async (info) => info.size + (await fileBytes(`${input.databasePath}-wal`)))
      .catch(() => null),
    readFile("/proc/net/dev", "utf8")
      .then(networkTotals)
      .catch(() => null),
  ]);
  return {
    cpuBusy,
    cpuTotal,
    memoryTotalBytes: os.totalmem(),
    memoryAvailableBytes: os.freemem(),
    serviceMemoryBytes: process.memoryUsage.rss(),
    disk,
    databaseBytes: database,
    network,
  };
}

export interface ProductionMachineSamplerOptions {
  readonly metrics: Pick<
    DeveloperMetricsPort,
    "recordMachineSample" | "recordServiceStop" | "forgetMachineSamples"
  >;
  readonly ownerId: string;
  readonly agentId: string;
  readonly now: () => number;
  readonly processStartedAt: string;
  readonly release: string | null;
  readonly retentionDays: number;
  readonly read: () => Promise<MachineReading>;
}

export class ProductionMachineSampler {
  readonly #options: ProductionMachineSamplerOptions;
  #previous: MachineReading | undefined;

  constructor(options: ProductionMachineSamplerOptions) {
    this.#options = options;
  }

  async sample(): Promise<void> {
    const reading = await this.#options.read();
    const previous = this.#previous;
    this.#previous = reading;
    const elapsed = previous === undefined ? 0 : reading.cpuTotal - previous.cpuTotal;
    const busy = previous === undefined ? 0 : reading.cpuBusy - previous.cpuBusy;
    const now = this.#options.now();
    const sample: MachineSample = {
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      minute: new Date(Math.floor(now / MINUTE_MS) * MINUTE_MS).toISOString(),
      processStartedAt: this.#options.processStartedAt,
      release: this.#options.release,
      cpuPermille: elapsed > 0 ? Math.round(Math.min(1, Math.max(0, busy / elapsed)) * 1000) : null,
      memoryUsedBytes: Math.max(0, reading.memoryTotalBytes - reading.memoryAvailableBytes),
      memoryTotalBytes: reading.memoryTotalBytes,
      serviceMemoryBytes: reading.serviceMemoryBytes,
      diskFreeBytes: reading.disk?.availableBytes ?? null,
      diskTotalBytes: reading.disk?.totalBytes ?? null,
      databaseBytes: reading.databaseBytes,
      networkReceivedBytes: reading.network?.received ?? null,
      networkSentBytes: reading.network?.sent ?? null,
    };
    await this.#options.metrics.recordMachineSample(sample);
  }

  async stop(): Promise<void> {
    await this.#options.metrics.recordServiceStop({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      processStartedAt: this.#options.processStartedAt,
      stoppedAt: new Date(this.#options.now()).toISOString(),
    });
  }

  forgetExpired(): Promise<number> {
    return this.#options.metrics.forgetMachineSamples({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      before: new Date(this.#options.now() - this.#options.retentionDays * DAY_MS).toISOString(),
    });
  }

  static msUntilNextMinute(now: number): number {
    return MINUTE_MS - (now % MINUTE_MS);
  }
}
