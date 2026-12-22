export const MODEL_UNAVAILABLE_DETAIL_LIMIT = 400;

export type ModelRefusalReason = "key_rejected" | "quota_exceeded" | "refused" | "gone";

export interface ModelAvailabilityScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface ModelUnavailability {
  readonly modelRef: string;
  readonly provider: string;
  readonly reason: ModelRefusalReason;
  readonly httpStatus: number;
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
