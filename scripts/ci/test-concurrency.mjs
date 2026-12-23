import { availableParallelism, totalmem } from "node:os";

export const integrationWorkerLimits = Object.freeze({
  maximum: 3,
  cpusPerWorker: 1,
  memoryMiBPerWorker: 2048,
});

export const sharedWorkerLimits = Object.freeze({
  reservedCpus: 1,
  cpusPerWorker: 1,
  memoryMiBPerWorker: 2048,
});

export function testWorkerCount(
  project,
  { availableCpus = availableParallelism(), memoryBytes = totalmem() } = {},
) {
  if (!project.fileParallelism) return 1;
  const {
    maximum = availableCpus,
    reservedCpus = 0,
    cpusPerWorker,
    memoryMiBPerWorker,
  } = project.workerLimits ?? sharedWorkerLimits;
  if (
    ![maximum, cpusPerWorker, memoryMiBPerWorker, availableCpus, memoryBytes].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    !Number.isSafeInteger(reservedCpus) ||
    reservedCpus < 0
  )
    throw new Error("CI_TEST_WORKER_BUDGET_INVALID");
  return Math.max(
    1,
    Math.min(
      maximum,
      Math.floor((availableCpus - reservedCpus) / cpusPerWorker),
      Math.floor(memoryBytes / (memoryMiBPerWorker * 1024 ** 2)),
    ),
  );
}
