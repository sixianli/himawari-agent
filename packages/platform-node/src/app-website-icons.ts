import { Parser } from "htmlparser2";
import type { AppIcon, AppIconFetch } from "./app-connection-profiles.js";

const PAGE_BYTES_MAXIMUM = 1024 * 1024;
const MANIFEST_BYTES_MAXIMUM = 256 * 1024;
const READ_TIMEOUT_MS = 10_000;
const REDIRECTS_MAXIMUM = 4;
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

async function openPage(
  address: URL,
  fetchIcon: AppIconFetch,
): Promise<{ readonly url: URL; readonly html: string } | undefined> {
  let url = address;
  for (let hop = 0; hop <= REDIRECTS_MAXIMUM; hop += 1) {
    if (url.protocol !== "https:") return undefined;
    const response = await fetchIcon(url, AbortSignal.timeout(READ_TIMEOUT_MS));
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next !== null) {
      await response.body?.cancel();
      if (!URL.canParse(next, url.href)) return undefined;
      url = new URL(next, url);
      continue;
    }
    const body = await boundedBody(response, PAGE_BYTES_MAXIMUM, "</head>");
    return body && { url, html: body.toString("utf8") };
  }
  return undefined;
}

function iconLinks(html: string, page: URL): readonly IconLink[] {
  const links: IconLink[] = [];
  const parser = new Parser({
    onopentag(name, { rel = "", href, type, sizes, media }) {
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
  return links;
}

export async function readWebsiteIcons(
  website: URL,
  fetchIcon: AppIconFetch,
): Promise<readonly AppIcon[]> {
  const page = await openPage(website, fetchIcon).catch(() => undefined);
  if (!page) return [];
  const links = iconLinks(page.html, page.url);
  const found: AppIcon[] = [];
  for (const kind of PREFERENCE)
    for (const { rel, href, icon } of links) {
      if (rel !== kind) continue;
      if (kind === "manifest")
        found.push(...(await readWebManifestIcons(href, fetchIcon).catch(() => [])));
      else found.push(icon);
    }
  found.push({ src: new URL("/apple-touch-icon.png", page.url).href });
  return [...new Map(found.map((icon) => [icon.src, icon])).values()];
}
