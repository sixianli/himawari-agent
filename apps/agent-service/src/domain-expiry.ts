const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 5_000;

export interface DomainExpiryOptions {
  readonly domain: string;
  readonly now: () => number;
  readonly fetch?: typeof fetch;
}

function registryOf(bootstrap: unknown, domain: string): string | undefined {
  const services = (bootstrap as { readonly services?: unknown })?.services;
  if (!Array.isArray(services)) return undefined;
  const ending = domain.slice(domain.lastIndexOf(".") + 1);
  for (const [endings, urls] of services as [unknown, unknown][])
    if (Array.isArray(endings) && endings.includes(ending) && Array.isArray(urls))
      return urls.find((url) => typeof url === "string" && url.startsWith("https://"));
  return undefined;
}

function expiryOf(record: unknown): string | null {
  const events = (record as { readonly events?: unknown })?.events;
  if (!Array.isArray(events)) return null;
  const date = events.find(
    (event) => (event as { eventAction?: unknown })?.eventAction === "expiration",
  )?.eventDate;
  const at = typeof date === "string" ? Date.parse(date) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

export class DomainExpiry {
  readonly #options: DomainExpiryOptions;
  #known: string | null = null;
  #readAgainAt = 0;
  #reading: Promise<void> | undefined;

  constructor(options: DomainExpiryOptions) {
    this.#options = options;
  }

  async read(): Promise<string | null> {
    if (this.#options.now() >= this.#readAgainAt) {
      this.#reading ??= this.#refresh().finally(() => {
        this.#reading = undefined;
      });
      await this.#reading;
    }
    return this.#known;
  }

  async #refresh(): Promise<void> {
    const { domain, now } = this.#options;
    try {
      const registry = registryOf(await this.#json(BOOTSTRAP_URL), domain);
      const expiry = registry
        ? expiryOf(await this.#json(new URL(`domain/${domain}`, registry).href))
        : null;
      if (expiry !== null) this.#known = expiry;
      this.#readAgainAt = now() + (expiry === null ? RETRY_MS : REFRESH_MS);
    } catch {
      this.#readAgainAt = now() + RETRY_MS;
    }
  }

  async #json(url: string): Promise<unknown> {
    const read = this.#options.fetch ?? fetch;
    const response = await read(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`RDAP_${response.status}`);
    return response.json();
  }
}
