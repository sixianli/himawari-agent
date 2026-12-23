export interface TestWorkerLimits {
  readonly maximum?: number;
  readonly reservedCpus?: number;
  readonly cpusPerWorker: number;
  readonly memoryMiBPerWorker: number;
}

export const integrationWorkerLimits: Readonly<TestWorkerLimits>;
export const sharedWorkerLimits: Readonly<TestWorkerLimits>;

export function testWorkerCount(
  project: {
    readonly id?: string;
    readonly fileParallelism?: boolean;
    readonly workerLimits?: TestWorkerLimits;
  },
  resources?: { readonly availableCpus?: number; readonly memoryBytes?: number },
): number;
