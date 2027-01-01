import { Parser } from "htmlparser2";
import { getDomain } from "tldts";
import type { AppIcon, AppIconFetch } from "./app-connection-profiles.js";

const PAGE_BYTES_MAXIMUM = 1024 * 1024;
const MANIFEST_BYTES_MAXIMUM = 256 * 1024;
const READ_TIMEOUT_MS = 10_000;
const REDIRECTS_MAXIMUM = 4;
const WEBSITE_APPS_URL = "https://app-site-association.cdn-apple.com/a/v1/";
const STORE_LOOKUP_URL = "https://itunes.apple.com/lookup";
const STORE_SEARCH_URL = "https://itunes.apple.com/search";
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const TITLE_BREAK = /\s*[:：|｜(（]|\s[-–—]\s|(?<=\p{Script=Han})\s*[-–—]/u;
const STORE_BYTES_MAXIMUM = 1024 * 1024;
const BUNDLES_MAXIMUM = 50;
const SEARCH_RESULTS = "25";
const BUNDLE_OF_WEBSITE = /"[A-Z0-9]{10}\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)"/gu;
const OPENS_HOME = /^(?!$)\**[/?]?\**$/u;
const PREFERENCE = ["icon", "manifest", "apple-touch-icon", "fluid-icon", "mask-icon"];

interface IconLink {
  readonly rel: string;
  readonly href: URL;
  readonly icon: AppIcon;
}

export async function boundedBody(
  response: Response,
  maximum: number,
  until?: string,
): Promise<Buffer | undefined> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maximum) return undefined;
    chunks.push(Buffer.from(chunk));
    if (until && Buffer.concat(chunks.slice(-2)).includes(until)) break;
  }
  return Buffer.concat(chunks);
}

function manifestIcons(text: string, manifest: URL): readonly AppIcon[] {
  const { icons } = JSON.parse(text) as { readonly icons?: unknown };
  if (!Array.isArray(icons)) return [];
  return icons.flatMap((icon: Record<string, unknown> | null) => {
    const src = icon?.["src"];
    if (typeof src !== "string" || !URL.canParse(src, manifest.href)) return [];
    const { type, sizes, purpose } = icon as Record<string, unknown>;
    if (typeof purpose === "string" && !purpose.split(" ").includes("any")) return [];
    return [
      {
        src: new URL(src, manifest).href,
        ...(typeof type === "string" ? { mimeType: type } : {}),
        ...(typeof sizes === "string" ? { sizes: sizes.split(" ") } : {}),
      },
    ];
  });
}

export async function readWebManifestIcons(
  manifest: URL,
  fetchIcon: AppIconFetch,
): Promise<readonly AppIcon[]> {
  const body = await boundedBody(
    await fetchIcon(manifest, AbortSignal.timeout(READ_TIMEOUT_MS)),
    MANIFEST_BYTES_MAXIMUM,
  );
  if (!body) throw new Error("APP_MANIFEST_UNREADABLE");
  return manifestIcons(body.toString("utf8"), manifest);
}

function handedToSibling(asked: URL, reached: URL): boolean {
  const domain = getDomain(asked.href);
  return (
    asked.hostname !== reached.hostname &&
    asked.hostname !== domain &&
    asked.hostname !== `www.${domain}` &&
    domain === getDomain(reached.href)
  );
}

async function openPage(
  address: URL,
  fetchIcon: AppIconFetch,
): Promise<{ readonly url: URL; readonly html: string; readonly isPage: boolean } | undefined> {
  let url = address;
  for (let hop = 0; hop <= REDIRECTS_MAXIMUM; hop += 1) {
    if (url.protocol !== "https:") return undefined;
    const response = await fetchIcon(url, AbortSignal.timeout(READ_TIMEOUT_MS));
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next !== null) {
      await response.body?.cancel();
      if (!URL.canParse(next, url.href)) return undefined;
      url = new URL(next, url);
      if (url.protocol === "http:") url.protocol = "https:";
      continue;
    }
    const body = await boundedBody(response, PAGE_BYTES_MAXIMUM, "</head>");
    if (handedToSibling(address, url)) return undefined;
    const isPage = (response.headers.get("content-type") ?? "").startsWith("text/html");
    return body && { url, html: body.toString("utf8"), isPage };
  }
  return undefined;
}

function readHead(
  html: string,
  page: URL,
): { readonly links: readonly IconLink[]; readonly calls: string } {
  const links: IconLink[] = [];
  let calls = "";
  let inTitle = false;
  const parser = new Parser({
    ontext(text) {
      if (inTitle) calls += text;
    },
    onclosetag(name) {
      if (name === "title") inTitle = false;
    },
    onopentag(name, { rel = "", href, type, sizes, media, property, content }) {
      if (name === "title") inTitle = true;
      if (name === "meta" && property === "og:site_name") calls += ` ${content ?? ""} `;
      if (name !== "link" || !href || !URL.canParse(href, page.href)) return;
      const kinds = rel.toLowerCase().replace("-precomposed", "").split(/\s+/u);
      const kind = PREFERENCE.find((known) => kinds.includes(known));
      if (kind === undefined) return;
      const scheme = /prefers-color-scheme:\s*(light|dark)/iu.exec(media ?? "")?.[1];
      const address = new URL(href, page);
      links.push({
        rel: kind,
        href: address,
        icon: {
          src: address.href,
          ...(type ? { mimeType: type } : {}),
          ...(sizes ? { sizes: sizes.split(/\s+/u) } : {}),
          ...(scheme ? { theme: scheme.toLowerCase() } : {}),
        },
      });
    },
  });
  parser.write(html);
  parser.end();
  return { links, calls: plainName(calls) };
}

export interface WebsiteReading {
  readonly icons: readonly AppIcon[];
  readonly calls: string;
  readonly isPage: boolean;
}

export async function readWebsite(
  website: URL,
  fetchIcon: AppIconFetch,
): Promise<WebsiteReading | undefined> {
  const page = await openPage(website, fetchIcon).catch(() => undefined);
  if (!page) return undefined;
  const { links, calls } = readHead(page.html, page.url);
  const found: AppIcon[] = [];
  for (const kind of PREFERENCE)
    for (const { rel, href, icon } of links) {
      if (rel !== kind) continue;
      if (kind === "manifest")
        found.push(...(await readWebManifestIcons(href, fetchIcon).catch(() => [])));
      else found.push(icon);
    }
  found.push({ src: new URL("/apple-touch-icon.png", page.url).href });
  const icons = [...new Map(found.map((icon) => [icon.src, icon])).values()];
  return { icons, calls, isPage: page.isPage };
}

export const plainName = (name: string) => name.normalize("NFKC").toLowerCase().trim();

const firstPart = (title: string) => plainName(title.split(TITLE_BREAK)[0] ?? title);

interface PhoneApp {
  readonly title: string;
  readonly picture: string;
  readonly seller: string | null;
  readonly bundle: string;
  readonly maker: unknown;
}

async function readText(address: URL, fetchIcon: AppIconFetch): Promise<string | undefined> {
  try {
    const body = await boundedBody(
      await fetchIcon(address, AbortSignal.timeout(READ_TIMEOUT_MS)),
      STORE_BYTES_MAXIMUM,
    );
    return body?.toString("utf8");
  } catch {
    return undefined;
  }
}

async function askStore(
  address: string,
  question: Readonly<Record<string, string>>,
  fetchIcon: AppIconFetch,
): Promise<readonly PhoneApp[] | undefined> {
  const url = new URL(address);
  url.search = new URLSearchParams(question).toString();
  const answer = await readText(url, fetchIcon);
  if (answer === undefined) return undefined;
  const { results } = JSON.parse(answer) as { readonly results?: unknown };
  return (Array.isArray(results) ? results : []).flatMap(
    (
      found: {
        readonly trackName?: unknown;
        readonly artworkUrl512?: unknown;
        readonly sellerUrl?: unknown;
        readonly bundleId?: unknown;
        readonly artistId?: unknown;
      } | null,
    ) =>
      typeof found?.trackName === "string" && typeof found.artworkUrl512 === "string"
        ? [
            {
              title: found.trackName,
              picture: found.artworkUrl512,
              seller: typeof found.sellerUrl === "string" ? getDomain(found.sellerUrl) : null,
              bundle: typeof found.bundleId === "string" ? found.bundleId.toLowerCase() : "",
              maker: found.artistId,
            },
          ]
        : [],
  );
}

interface LinkedPage {
  readonly "/"?: unknown;
  readonly "?"?: unknown;
  readonly "#"?: unknown;
  readonly exclude?: unknown;
}

interface LinkedApp {
  readonly components?: unknown;
  readonly paths?: unknown;
}

function opensHome({ components, paths }: LinkedApp): boolean {
  const pages: readonly LinkedPage[] = Array.isArray(components)
    ? components
    : (Array.isArray(paths) ? paths : []).map((path) => {
        const [, not, page] = /^(NOT )?(.*)$/su.exec(String(path)) ?? [];
        return { "/": page, exclude: not !== undefined };
      });
  const home = pages.find(
    (page) =>
      page["?"] === undefined &&
      page["#"] === undefined &&
      OPENS_HOME.test(String(page["/"] ?? "*")),
  );
  return home !== undefined && home.exclude !== true;
}

const bundlesIn = (text: string) =>
  Array.from(text.matchAll(BUNDLE_OF_WEBSITE), ([, bundle]) => bundle ?? "");

function homeBundlesIn(text: string): readonly string[] {
  try {
    const { applinks } = JSON.parse(text) as {
      readonly applinks?: { readonly details?: unknown };
    };
    const details: readonly LinkedApp[] = Array.isArray(applinks?.details) ? applinks.details : [];
    return bundlesIn(JSON.stringify(details.filter(opensHome)));
  } catch {
    return [];
  }
}

async function bundlesOf(
  websites: readonly URL[],
  fetchIcon: AppIconFetch,
): Promise<{ readonly bundles: readonly string[]; readonly home: readonly string[] }> {
  const hosts = new Set(
    websites.flatMap(({ hostname }) => {
      const host = hostname.replace(/^(?:www|m)\./u, "");
      return [host, `www.${host}`, `m.${host}`];
    }),
  );
  const linked = await Promise.all(
    [...hosts].map((host) => readText(new URL(host, WEBSITE_APPS_URL), fetchIcon)),
  );
  const texts = linked.map((text) => text ?? "");
  const home = texts.flatMap(homeBundlesIn);
  const bundles = [...new Set([...home, ...texts.flatMap(bundlesIn)])].slice(0, BUNDLES_MAXIMUM);
  return { bundles, home: home.map((bundle) => bundle.toLowerCase()) };
}

export interface PhoneAppIcons {
  readonly named: AppIcon | undefined;
  readonly likely: AppIcon | undefined;
  readonly refused: boolean;
}

function storesFor(name: string): readonly string[] {
  if (KANA.test(name)) return ["jp", "us", "cn"];
  return HAN.test(name) ? ["cn", "us", "jp"] : ["us", "cn", "jp"];
}

function fromMakerOf(websites: readonly URL[], apps: readonly PhoneApp[]): readonly PhoneApp[] {
  const domains = new Set(websites.map(({ href }) => getDomain(href)));
  const labels = new Set([...domains].map((domain) => domain?.split(".")[0]));
  const makers = new Set(
    apps
      .filter(
        ({ seller, bundle }) =>
          (seller !== null && domains.has(seller)) ||
          bundle.split(".").some((part) => labels.has(part)),
      )
      .map(({ maker }) => maker),
  );
  return apps.filter(({ maker }) => maker !== undefined && makers.has(maker));
}

export async function readPhoneAppIcons(
  app: {
    readonly names: readonly string[];
    readonly websites: readonly URL[];
    readonly searchesStore: boolean;
  },
  fetchIcon: AppIconFetch,
): Promise<PhoneAppIcons> {
  const iconOf = (found: PhoneApp | undefined) => found && { src: found.picture };
  const names = app.names.map(plainName);
  const sameName = ({ title }: PhoneApp) => names.includes(plainName(title));
  const sameFirstPart = ({ title }: PhoneApp) => names.includes(firstPart(title));
  const shorterName = ({ title }: PhoneApp) => {
    const first = firstPart(title);
    return first.length > 1 && names.some((name) => name.startsWith(first));
  };
  const found = (apps: readonly PhoneApp[]) => {
    const named = apps.find(sameName) ?? apps.find(sameFirstPart);
    return named && { named: iconOf(named), likely: undefined, refused: false };
  };
  const { bundles, home } = await bundlesOf(app.websites, fetchIcon);
  const answers =
    bundles.length === 0
      ? []
      : await Promise.all(
          storesFor(app.names.join()).map((country) =>
            askStore(STORE_LOOKUP_URL, { bundleId: bundles.join(","), country }, fetchIcon),
          ),
        );
  let refused = answers.includes(undefined);
  const places = new Map(bundles.map((bundle, place) => [bundle.toLowerCase(), place]));
  const placeOf = ({ bundle }: PhoneApp) => places.get(bundle) ?? bundles.length;
  const linked = answers
    .flatMap((apps) => apps ?? [])
    .sort((left, right) => placeOf(left) - placeOf(right));
  const own = found(linked);
  if (own) return own;
  const startsAlike = ({ title }: PhoneApp) =>
    names.some((name) => plainName(title).startsWith(name));
  const likely =
    linked.find(startsAlike) ??
    (app.searchesStore ? undefined : linked.find(({ bundle }) => home.includes(bundle)));
  if (likely || !app.searchesStore) return { named: undefined, likely: iconOf(likely), refused };
  const made: PhoneApp[] = [];
  for (const term of app.names)
    for (const country of storesFor(term)) {
      if (refused || made.some(sameName)) break;
      const question = { term, country, entity: "software", limit: SEARCH_RESULTS };
      const apps = await askStore(STORE_SEARCH_URL, question, fetchIcon);
      refused ||= apps === undefined;
      made.push(...fromMakerOf(app.websites, apps ?? []));
    }
  const searched = found(made);
  if (searched) return searched;
  const shorter = made.find(shorterName);
  if (shorter) return { named: iconOf(shorter), likely: undefined, refused: false };
  return { named: undefined, likely: undefined, refused };
}
