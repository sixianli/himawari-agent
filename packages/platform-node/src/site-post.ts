import { convert } from "html-to-text";
import { getDomain } from "tldts";
import { type Dispatcher, fetch } from "undici";
import { maskedPublicFetchUrl } from "./exa-public-search.js";

export const OEMBED_REGISTRY_URL = "https://oembed.com/providers.json";
const registryLifetimeMs = 24 * 60 * 60 * 1000;
const registryRetryMs = 5 * 60 * 1000;
const registryByteLimit = 8 * 1024 * 1024;
const answerByteLimit = 1024 * 1024;
const readBudgetMs = 8000;
const fieldLimit = 1024;

export interface SitePost {
  readonly site: string;
  readonly url: string;
  readonly title: string | null;
  readonly author: string | null;
  readonly authorUrl: string | null;
  readonly text: string | null;
  readonly byline: string | null;
  readonly textCut: boolean;
}

export type SitePostAnswer =
  | { readonly status: "unsupported" }
  | { readonly status: "refused"; readonly site: string }
  | { readonly status: "unreachable"; readonly site: string }
  | { readonly status: "read"; readonly post: SitePost };

export interface SitePostReader {
  read(url: string, signal?: AbortSignal): Promise<SitePostAnswer>;
}

interface RegisteredSite {
  readonly name: string;
  readonly endpoint: string;
  readonly schemes: readonly string[];
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const line = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, fieldLimit) : null;

export function matchesScheme(scheme: string, url: string): boolean {
  const parts = scheme.split("*");
  const first = parts[0] ?? "";
  if (parts.length === 1) return url === scheme;
  const last = parts.at(-1) ?? "";
  if (!url.startsWith(first) || !url.endsWith(last)) return false;
  let position = first.length;
  const end = url.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = url.indexOf(part, position);
    if (found < 0 || found + part.length > end) return false;
    position = found + part.length;
  }
  return position <= end;
}

export function parseSiteRegistry(value: unknown): readonly RegisteredSite[] {
  return list(value).flatMap((entry) => {
    const provider = record(entry);
    const name = line(provider["provider_name"]);
    return list(provider["endpoints"]).flatMap((item) => {
      const endpoint = record(item);
      const address = line(endpoint["url"])?.replaceAll("{format}", "json");
      const schemes = list(endpoint["schemes"]).filter(
        (scheme): scheme is string => typeof scheme === "string",
      );
      return name && address && URL.canParse(address) && schemes.length
        ? [{ name, endpoint: address, schemes }]
        : [];
    });
  });
}

export function registrableSite(host: string): string | null {
  return getDomain(host);
}

const secure = (url: string) => url.replace(/^http:/iu, "https:");

export function registeredSite(
  sites: readonly RegisteredSite[],
  url: string,
): RegisteredSite | undefined {
  const domain = getDomain(url);
  if (!domain) return undefined;
  return sites.find(
    ({ endpoint, schemes }) =>
      getDomain(endpoint) === domain &&
      schemes.some((scheme) => matchesScheme(secure(scheme), secure(url))),
  );
}

const silent = ["img", "iframe", "script", "style", "video", "audio"].map((selector) => ({
  selector,
  format: "skip",
}));
const wordsOnly = [
  { selector: "a", options: { ignoreHref: true } },
  { selector: "blockquote", format: "block" },
  ...silent,
];

export function parseSitePost(
  value: unknown,
  site: string,
  requested: string,
  answeredBy: string = requested,
): SitePost | null {
  const answer = record(value);
  const html = typeof answer["html"] === "string" ? answer["html"] : "";
  const text = convert(html, {
    wordwrap: false,
    baseElements: { selectors: ["p"], returnDomByDefault: false },
    selectors: wordsOnly,
  }).trim();
  const byline = text
    ? convert(html, {
        wordwrap: false,
        selectors: [...wordsOnly, { selector: "p", format: "skip" }],
      }).trim()
    : "";
  const title = line(answer["title"]);
  const author = line(answer["author_name"]);
  if (!text && !title && !author) return null;
  const answered = line(answer["url"]);
  const canonical =
    answered &&
    URL.canParse(answered) &&
    [requested, answeredBy].some((address) => getDomain(address) === getDomain(answered))
      ? new URL(answered)
      : new URL(requested);
  canonical.hash = "";
  return {
    site: line(answer["provider_name"]) ?? site,
    url: canonical.href,
    title,
    author,
    authorUrl: line(answer["author_url"]),
    text: text || null,
    byline: byline || null,
    textCut: text.endsWith("…"),
  };
}

export class OembedSitePostReader implements SitePostReader {
  readonly #dispatcher: Dispatcher;
  readonly #now: () => number;
  #registry: { readonly sites: readonly RegisteredSite[]; readonly freshUntil: number } | undefined;
  #loading: Promise<readonly RegisteredSite[]> | undefined;

  constructor(options: { readonly dispatcher: Dispatcher; readonly now?: () => number }) {
    this.#dispatcher = options.dispatcher;
    this.#now = options.now ?? (() => Date.now());
  }

  async read(url: string, signal?: AbortSignal): Promise<SitePostAnswer> {
    const budget = AbortSignal.timeout(readBudgetMs);
    const bounded = signal ? AbortSignal.any([signal, budget]) : budget;
    let requested: string;
    let site: RegisteredSite | undefined;
    try {
      requested = maskedPublicFetchUrl(url);
      site = registeredSite(await this.#sites(), requested);
    } catch {
      signal?.throwIfAborted();
      return { status: "unsupported" };
    }
    if (!site) return { status: "unsupported" };
    const address = new URL(site.endpoint);
    address.searchParams.set("url", requested);
    address.searchParams.set("format", "json");
    try {
      const answer = await this.#json(address.href, answerByteLimit, bounded);
      if (answer.status >= 500 || answer.status === 429)
        return { status: "unreachable", site: site.name };
      if (answer.status !== 200) return { status: "refused", site: site.name };
      const post = parseSitePost(answer.value, site.name, requested, answer.url);
      return post ? { status: "read", post } : { status: "unsupported" };
    } catch {
      signal?.throwIfAborted();
      return { status: "unreachable", site: site.name };
    }
  }

  async #sites(): Promise<readonly RegisteredSite[]> {
    if (this.#registry && this.#registry.freshUntil > this.#now()) return this.#registry.sites;
    this.#loading ??= this.#loadSites().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async #loadSites(): Promise<readonly RegisteredSite[]> {
    try {
      const { status, value } = await this.#json(
        OEMBED_REGISTRY_URL,
        registryByteLimit,
        AbortSignal.timeout(readBudgetMs),
      );
      const sites = parseSiteRegistry(value);
      if (status !== 200 || !sites.length) throw new Error("SITE_REGISTRY_UNAVAILABLE");
      this.#registry = { sites, freshUntil: this.#now() + registryLifetimeMs };
      return sites;
    } catch (error) {
      if (!this.#registry) throw error;
      this.#registry = { ...this.#registry, freshUntil: this.#now() + registryRetryMs };
      return this.#registry.sites;
    }
  }

  async #json(
    url: string,
    byteLimit: number,
    signal: AbortSignal,
  ): Promise<{ readonly status: number; readonly url: string; readonly value: unknown }> {
    const response = await fetch(url, {
      dispatcher: this.#dispatcher,
      signal,
      headers: { accept: "application/json" },
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, url: response.url, value: null };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > byteLimit) throw new Error("SITE_POST_TOO_LARGE");
      chunks.push(chunk);
    }
    return {
      status: 200,
      url: response.url,
      value: JSON.parse(Buffer.concat(chunks).toString("utf8")),
    };
  }
}
