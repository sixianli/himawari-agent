import { availableParallelism, totalmem } from "node:os";

export const integrationWorkerLimits = Object.freeze({
  maximum: 3,
  cpusPerWorker: 1,
  memoryMiBPerWorker: 2048,
});

export const sharedWorkerLimits = Object.freeze({ cpusPerWorker: 1, memoryMiBPerWorker: 2048 });
const projectsSharingTheMachine = new Set(["tooling"]);

export function testWorkerCount(
  project,
  { availableCpus = availableParallelism(), memoryBytes = totalmem() } = {},
) {
  const limits =
    project.workerLimits ??
    (projectsSharingTheMachine.has(project.id) ? sharedWorkerLimits : undefined);
  if (!project.fileParallelism || !limits) return 1;
  const { maximum = availableCpus, cpusPerWorker, memoryMiBPerWorker } = limits;
  if (
    ![maximum, cpusPerWorker, memoryMiBPerWorker, availableCpus, memoryBytes].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  )
    throw new Error("CI_TEST_WORKER_BUDGET_INVALID");
  return Math.max(
    1,
    Math.min(
      maximum,
      Math.floor(availableCpus / cpusPerWorker),
      Math.floor(memoryBytes / (memoryMiBPerWorker * 1024 ** 2)),
    ),
  );
}
