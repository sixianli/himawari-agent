export const MODEL_UNAVAILABLE_STATUSES = Object.freeze([401, 402, 403, 404, 410] as const);

export type ModelUnavailableStatus = (typeof MODEL_UNAVAILABLE_STATUSES)[number];

export const MODEL_UNAVAILABLE_DETAIL_LIMIT = 400;

export function isModelUnavailableStatus(status: number): status is ModelUnavailableStatus {
  return (MODEL_UNAVAILABLE_STATUSES as readonly number[]).includes(status);
}

export interface ModelAvailabilityScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface ModelUnavailability {
  readonly modelRef: string;
  readonly provider: string;
  readonly httpStatus: ModelUnavailableStatus;
  readonly detail: string;
  readonly foundAt: string;
  readonly checkedAt: string;
}

export interface ModelAvailabilityStorePort {
  list(scope: ModelAvailabilityScope): Promise<readonly ModelUnavailability[]>;
  record(
    input: ModelAvailabilityScope &
      Omit<ModelUnavailability, "foundAt" | "checkedAt"> & {
        readonly at: string;
      },
  ): Promise<ModelUnavailability>;
  clear(input: ModelAvailabilityScope & { readonly modelRef: string }): Promise<boolean>;
}
