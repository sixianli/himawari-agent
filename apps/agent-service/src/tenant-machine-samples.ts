import path from "node:path";
import type { ClockPort, ProductConfiguration } from "@himawari-agent/application";
import { MACHINE_SAMPLE_RETENTION_DAYS } from "@himawari-agent/application/developer-metrics";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type StateRootLayout,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { ProductionMachineSampler, readMachine } from "./production-machine-sampler.js";
import { runningRelease } from "./production-release-start.js";
import type { ProductionServiceLifecycle } from "./production-service-lifecycle.js";

const MACHINE_SAMPLE_INTERVAL_MS = 60_000;

const MACHINE_SAMPLE_SWEEP_INTERVAL_MS = 3_600_000;

export interface MachineSamplesNeeds {
  readonly configuration: ProductConfiguration;
  readonly errorOutput: NodeJS.WritableStream;
  readonly repository: SqliteProductStateRepository;
  readonly clock: ClockPort;
  readonly layout: StateRootLayout;
  readonly runtimeTimers: Set<NodeJS.Timeout>;
  readonly lifecycle: ProductionServiceLifecycle;
}

export function startMachineSamples({
  configuration,
  errorOutput,
  repository,
  clock,
  layout,
  runtimeTimers,
  lifecycle,
}: MachineSamplesNeeds) {
  if (configuration.runPolicy?.operator === true) {
    const machineFailure = (event: string) => (error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event,
        code: stableErrorCode(error),
      });
    const machine = new ProductionMachineSampler({
      metrics: repository.developerMetrics(),
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      now: () => Date.parse(clock.now()),
      processStartedAt: new Date(
        Date.parse(clock.now()) - Math.round(process.uptime() * 1000),
      ).toISOString(),
      release: runningRelease(),
      retentionDays:
        configuration.runPolicy.machineSampleRetentionDays ?? MACHINE_SAMPLE_RETENTION_DAYS,
      read: () =>
        readMachine({
          stateRoot: configuration.stateRoot,
          databasePath: path.join(layout.data, "product.sqlite"),
        }),
    });
    const sampleMachine = () =>
      void machine.sample().catch(machineFailure("machine-sample.record_failed"));
    const forgetMachine = () =>
      void machine.forgetExpired().catch(machineFailure("machine-sample.sweep_failed"));
    sampleMachine();
    forgetMachine();
    const firstMinute = setTimeout(
      () => {
        sampleMachine();
        const everyMinute = setInterval(sampleMachine, MACHINE_SAMPLE_INTERVAL_MS);
        everyMinute.unref();
        runtimeTimers.add(everyMinute);
      },
      ProductionMachineSampler.msUntilNextMinute(Date.parse(clock.now())),
    );
    firstMinute.unref();
    runtimeTimers.add(firstMinute);
    const machineSweep = setInterval(forgetMachine, MACHINE_SAMPLE_SWEEP_INTERVAL_MS);
    machineSweep.unref();
    runtimeTimers.add(machineSweep);
    lifecycle.register({
      name: "machine-sampler",
      stopAccepting: () => machine.stop().catch(machineFailure("machine-sample.stop_failed")),
      close: () => undefined,
    });
  }
}
