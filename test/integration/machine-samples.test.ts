import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
  schemaCatalog,
} from "@himawari-agent/persistence-sqlite";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  type MachineReading,
  networkTotals,
  ProductionMachineSampler,
  readMachine,
} from "../../apps/agent-service/src/production-machine-sampler.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = "owner-machine";
const AGENT_ID = "agent-machine";
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const STARTED = "2026-12-09T08:00:30.000Z";
const GB = 1024 ** 3;

function reading(cpuBusy: number, cpuTotal: number, received: number): MachineReading {
  return {
    cpuBusy,
    cpuTotal,
    memoryTotalBytes: 24 * GB,
    memoryAvailableBytes: 20 * GB,
    serviceMemoryBytes: GB,
    disk: { availableBytes: 118 * GB, totalBytes: 200 * GB },
    databaseBytes: 380 * 1024 * 1024,
    network: { received, sent: 2_000 },
  };
}

describe("[MS-1] machine samples every minute on an operator instance", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  const repositories: SqliteProductStateRepository[] = [];
  afterEach(async () => {
    await Promise.all(repositories.splice(0).map((repository) => repository.close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function open() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-machine-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = openQualifiedDatabase(databasePath);
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => STARTED,
    });
    repositories.push(repository);
    const rows = (sql: string) => {
      const reader = new Database(databasePath, { readonly: true });
      try {
        return reader.prepare(sql).all() as Record<string, unknown>[];
      } finally {
        reader.close();
      }
    };
    return { stateRoot, databasePath, repository, rows };
  }

  function sampler(
    repository: SqliteProductStateRepository,
    input: {
      readonly clock: { at: number };
      readonly readings: MachineReading[];
      readonly processStartedAt?: string;
    },
  ) {
    return new ProductionMachineSampler({
      metrics: repository.developerMetrics(),
      ...scope,
      now: () => input.clock.at,
      processStartedAt: input.processStartedAt ?? STARTED,
      release: "2026-12-09-c0123456789ab",
      retentionDays: 30,
      read: async () => input.readings.shift() as MachineReading,
    });
  }

  it("writes one row per minute with the processor share busy since the last sample", async () => {
    const { repository, rows } = await open();
    try {
      const clock = { at: Date.parse("2026-12-09T08:00:31.000Z") };
      const machine = sampler(repository, {
        clock,
        readings: [
          reading(1_000, 10_000, 5_000),
          reading(1_250, 11_000, 9_000),
          reading(1_700, 12_000, 9_500),
        ],
      });

      await machine.sample();
      clock.at = Date.parse("2026-12-09T08:01:00.500Z");
      await machine.sample();
      clock.at = Date.parse("2026-12-09T08:01:59.900Z");
      await machine.sample();

      expect(
        rows(
          `SELECT minute, cpu_permille, memory_used_bytes, service_memory_bytes, disk_free_bytes,
                  database_bytes, network_received_bytes FROM machine_samples ORDER BY minute`,
        ),
      ).toEqual([
        {
          minute: "2026-12-09T08:00:00.000Z",
          cpu_permille: null,
          memory_used_bytes: 4 * GB,
          service_memory_bytes: GB,
          disk_free_bytes: 118 * GB,
          database_bytes: 380 * 1024 * 1024,
          network_received_bytes: 5_000,
        },
        {
          minute: "2026-12-09T08:01:00.000Z",
          cpu_permille: 450,
          memory_used_bytes: 4 * GB,
          service_memory_bytes: GB,
          disk_free_bytes: 118 * GB,
          database_bytes: 380 * 1024 * 1024,
          network_received_bytes: 9_500,
        },
      ]);
      expect(
        rows("SELECT started_at, release, last_sample_at, stopped_at FROM service_processes"),
      ).toEqual([
        {
          started_at: STARTED,
          release: "2026-12-09-c0123456789ab",
          last_sample_at: "2026-12-09T08:01:00.000Z",
          stopped_at: null,
        },
      ]);
    } finally {
      await repository.close();
    }
  });

  it("marks a clean stop and leaves a crashed process without one", async () => {
    const { repository, rows } = await open();
    try {
      const clock = { at: Date.parse("2026-12-09T08:00:31.000Z") };
      await sampler(repository, { clock, readings: [reading(0, 1, 0)] }).sample();
      const restartedAt = "2026-12-09T08:03:10.000Z";
      clock.at = Date.parse("2026-12-09T08:03:11.000Z");
      const second = sampler(repository, {
        clock,
        readings: [reading(0, 1, 0)],
        processStartedAt: restartedAt,
      });
      await second.sample();
      clock.at = Date.parse("2026-12-09T08:04:00.000Z");
      await second.stop();

      expect(
        rows("SELECT started_at, stopped_at FROM service_processes ORDER BY started_at"),
      ).toEqual([
        { started_at: STARTED, stopped_at: null },
        { started_at: restartedAt, stopped_at: "2026-12-09T08:04:00.000Z" },
      ]);
      expect(rows("SELECT minute FROM machine_samples ORDER BY minute")).toEqual([
        { minute: "2026-12-09T08:00:00.000Z" },
        { minute: "2026-12-09T08:03:00.000Z" },
      ]);
    } finally {
      await repository.close();
    }
  });

  it("forgets samples older than the retention days and processes left with none", async () => {
    const { repository, rows } = await open();
    try {
      const clock = { at: Date.parse("2026-12-09T08:00:31.000Z") };
      await sampler(repository, { clock, readings: [reading(0, 1, 0)] }).sample();
      const laterStart = "2027-01-05T00:00:00.000Z";
      clock.at = Date.parse("2027-01-05T00:00:10.000Z");
      const later = sampler(repository, {
        clock,
        readings: [reading(0, 1, 0)],
        processStartedAt: laterStart,
      });
      await later.sample();
      clock.at = Date.parse("2027-01-09T00:00:00.000Z");

      expect(await later.forgetExpired()).toBe(1);
      expect(rows("SELECT minute FROM machine_samples")).toEqual([
        { minute: "2027-01-05T00:00:00.000Z" },
      ]);
      expect(rows("SELECT started_at FROM service_processes")).toEqual([
        { started_at: laterStart },
      ]);
      expect(await later.forgetExpired()).toBe(0);
    } finally {
      await repository.close();
    }
  });

  it("refuses a sample that is not stamped on a whole minute", async () => {
    const { repository } = await open();
    try {
      await expect(
        repository.developerMetrics().recordMachineSample({
          ...scope,
          minute: "2026-12-09T08:00:31.000Z",
          processStartedAt: STARTED,
          release: null,
          cpuPermille: null,
          memoryUsedBytes: 1,
          memoryTotalBytes: 2,
          serviceMemoryBytes: 1,
          diskFreeBytes: null,
          diskTotalBytes: null,
          databaseBytes: null,
          networkReceivedBytes: null,
          networkSentBytes: null,
        }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(
        schemaCatalog
          .filter((entry) => ["service_processes", "machine_samples"].includes(entry.table))
          .map((entry) => [entry.table, entry.productPort, entry.encryption]),
      ).toEqual([
        ["service_processes", "DeveloperMetricsPort", "metadata_only"],
        ["machine_samples", "DeveloperMetricsPort", "metadata_only"],
      ]);
    } finally {
      await repository.close();
    }
  });

  it("reads this machine: memory, disk under the state root and the database with its log", async () => {
    const { stateRoot } = await open();
    const databasePath = path.join(stateRoot, "sized.sqlite");
    await writeFile(databasePath, Buffer.alloc(4096));
    await writeFile(`${databasePath}-wal`, Buffer.alloc(1024));

    const machine = await readMachine({ stateRoot, databasePath });

    expect(machine.memoryTotalBytes).toBeGreaterThan(0);
    expect(machine.memoryAvailableBytes).toBeLessThanOrEqual(machine.memoryTotalBytes);
    expect(machine.serviceMemoryBytes).toBeGreaterThan(0);
    expect(machine.cpuTotal).toBeGreaterThan(machine.cpuBusy);
    expect(machine.disk?.totalBytes).toBeGreaterThan(0);
    expect(machine.databaseBytes).toBe(5120);
    expect(
      (await readMachine({ stateRoot, databasePath: path.join(stateRoot, "missing.sqlite") }))
        .databaseBytes,
    ).toBeNull();
  });
});

describe("[MS-2] network byte counters", () => {
  it("adds up every interface except loopback", () => {
    const procNetDev = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 9000000     100    0    0    0     0          0         0  9000000     100    0    0    0     0       0          0",
      "  eth0: 1500     10    0    0    0     0          0         0  700     5    0    0    0     0       0          0",
      "  ens3: 500     2    0    0    0     0          0         0  300     1    0    0    0     0       0          0",
    ].join("\n");

    expect(networkTotals(procNetDev)).toEqual({ received: 2000, sent: 1000 });
    expect(networkTotals(procNetDev.split("\n").slice(0, 3).join("\n"))).toBeNull();
  });
});
