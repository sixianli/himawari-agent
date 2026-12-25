import type { FetchFunction } from "@earendil-works/pi-ai";
import { type ProviderRefusal, readProviderRefusal } from "./provider-refusal.js";

export interface ProviderResponse {
  readonly status: number;
  readonly retryAfter: string | null;
  readonly shouldRetry: string | null;
  readonly host: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly detail: string;
  readonly refusal: ProviderRefusal | null;
}

const HEADER_LIMIT = 128;
export const PROVIDER_DETAIL_LIMIT = 400;

const headerText = (value: string | null): string | null =>
  value === null ? null : value.slice(0, HEADER_LIMIT);

const hostOf = (input: unknown): string | null => {
  try {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : typeof (input as { url?: unknown } | null)?.url === "string"
            ? (input as { url: string }).url
            : undefined;
    return href === undefined ? null : new URL(href).host;
  } catch {
    return null;
  }
};

export function providerDetail(text: string): string {
  return text.replace(/[^\x20-\x7e]/gu, "?").slice(0, PROVIDER_DETAIL_LIMIT);
}

export async function readProviderResponse(
  input: unknown,
  response: Response,
): Promise<ProviderResponse> {
  const body = response.ok
    ? ""
    : await response
        .clone()
        .text()
        .catch(() => "");
  return {
    status: response.status,
    retryAfter: headerText(
      response.headers.get("retry-after-ms")
        ? `${response.headers.get("retry-after-ms")}ms`
        : response.headers.get("retry-after"),
    ),
    shouldRetry: headerText(response.headers.get("x-should-retry")),
    host: hostOf(input),
    provider: headerText(response.headers.get("x-magpie-provider")),
    model: headerText(response.headers.get("x-magpie-model")),
    detail: providerDetail(body),
    refusal: response.ok ? null : readProviderRefusal(response.status, body),
  };
}

export function observeProviderResponses(
  fetch: FetchFunction,
  onResponse: ((response: ProviderResponse) => void) | undefined,
): FetchFunction {
  if (onResponse === undefined) return fetch;
  return async (input, init) => {
    const response = await fetch(input, init);
    try {
      onResponse(await readProviderResponse(input, response));
    } catch {}
    return response;
  };
}

export interface ProviderAcceptance {
  readonly fetch: FetchFunction;
  readonly rejectedBeforeOutput: () => { readonly httpStatus: number | null } | undefined;
}

export function observeProviderAcceptance(
  fetch: FetchFunction,
  refusedBeforeSending: (error: unknown) => boolean,
): ProviderAcceptance {
  let mayHaveBeenServed = false;
  let rejectedStatus: number | null | undefined;
  return {
    fetch: async (input, init) => {
      let response: Response;
      try {
        response = await fetch(input, init);
      } catch (error) {
        if (refusedBeforeSending(error)) rejectedStatus ??= null;
        else mayHaveBeenServed = true;
        throw error;
      }
      if (response.ok) mayHaveBeenServed = true;
      else rejectedStatus = response.status;
      return response;
    },
    rejectedBeforeOutput: () =>
      mayHaveBeenServed || rejectedStatus === undefined
        ? undefined
        : { httpStatus: rejectedStatus },
  };
}
