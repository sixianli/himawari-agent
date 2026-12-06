import {
  ApplicationPortError,
  type PayloadRecord,
  type PayloadRef,
  type PayloadStorePort,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";

export async function putPayloadOnce(
  payloads: Pick<PayloadStorePort, "get" | "put">,
  ref: string,
  build: () => Promise<PayloadRecord>,
): Promise<void> {
  if (await payloads.get(ref as PayloadRef)) return;
  try {
    await payloads.put(await build());
  } catch (error) {
    if (!(error instanceof ApplicationPortError) || error.code !== PORT_ERROR_CODES.DUPLICATE)
      throw error;
  }
}
