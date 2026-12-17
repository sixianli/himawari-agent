import type { FetchFunction } from "@earendil-works/pi-ai";

export interface CacheWriteTiers {
  readonly fiveMinuteTokens: number;
  readonly oneHourTokens: number;
}

export interface CacheFieldObservation {
  readonly fetch: FetchFunction;
  readonly reported: () => Promise<boolean>;
  readonly writeTiers: () => Promise<CacheWriteTiers | undefined>;
}

interface ResponseCacheFacts {
  readonly reported: boolean;
  readonly tiers: CacheWriteTiers | undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function usageReportsCache(usage: unknown): boolean {
  const fields = record(usage);
  if (fields === undefined) return false;
  return (
    count(record(fields["prompt_tokens_details"])?.["cached_tokens"]) ||
    count(fields["prompt_cache_hit_tokens"]) ||
    count(fields["cache_read_input_tokens"])
  );
}

function frameUsages(data: Record<string, unknown>): unknown[] {
  const choices = data["choices"];
  return [
    data["usage"],
    record(data["message"])?.["usage"],
    ...(Array.isArray(choices) ? choices.map((choice) => record(choice)?.["usage"]) : []),
  ];
}

export function usageWriteTiers(usage: unknown): CacheWriteTiers | undefined {
  const creation = record(record(usage)?.["cache_creation"]);
  if (creation === undefined) return undefined;
  const fiveMinute = creation["ephemeral_5m_input_tokens"];
  const oneHour = creation["ephemeral_1h_input_tokens"];
  if (!count(fiveMinute) && !count(oneHour)) return undefined;
  return {
    fiveMinuteTokens: count(fiveMinute) ? (fiveMinute as number) : 0,
    oneHourTokens: count(oneHour) ? (oneHour as number) : 0,
  };
}

async function responseCacheFacts(response: Response): Promise<ResponseCacheFacts> {
  if (response.body === null) return { reported: false, tiers: undefined };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reported = false;
  let tiers: CacheWriteTiers | undefined;
  const observeLine = (line: string): void => {
    if (!line.startsWith("data:") || !line.includes("usage")) return;
    const payload = line.slice(5).trim();
    if (payload.length === 0 || payload === "[DONE]") return;
    try {
      const data = record(JSON.parse(payload));
      if (data === undefined) return;
      for (const usage of frameUsages(data)) {
        if (usageReportsCache(usage)) reported = true;
        tiers = usageWriteTiers(usage) ?? tiers;
      }
    } catch {
      return;
    }
  };
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) observeLine(line);
      if (chunk.done) break;
    }
    if (buffer.length > 0) observeLine(buffer);
    return { reported, tiers };
  } finally {
    reader.releaseLock();
  }
}

export function observeCacheFields(fetch: FetchFunction): CacheFieldObservation {
  const observations: Promise<ResponseCacheFacts>[] = [];
  return {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.ok && response.body !== null)
        observations.push(
          responseCacheFacts(response.clone()).catch(() => ({ reported: false, tiers: undefined })),
        );
      return response;
    },
    reported: async () => (await Promise.all(observations)).some(({ reported }) => reported),
    writeTiers: async () => {
      const told = (await Promise.all(observations)).flatMap(({ tiers }) => (tiers ? [tiers] : []));
      return told.at(-1);
    },
  };
}
