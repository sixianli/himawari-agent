import type {
  AppConnectionProfile,
  AppConnectionScope,
  AppConnectionStorePort,
} from "@himawari-agent/application";
import { fetch as publicFetch } from "undici";
import { createPublicWebDispatcher } from "./public-web-egress.js";

export interface AppIcon {
  readonly src: string;
  readonly mimeType?: string | undefined;
  readonly sizes?: readonly string[] | undefined;
  readonly theme?: string | undefined;
}

export interface AppProfileReading {
  readonly icons: readonly AppIcon[];
  readonly canChange: boolean | null;
}

export type AppIconFetch = (url: URL, signal: AbortSignal) => Promise<Response>;

const IMAGE_BYTES_MAXIMUM = 128 * 1024;
const MANIFEST_BYTES_MAXIMUM = 256 * 1024;
const READ_TIMEOUT_MS = 10_000;
const CRISP_SIDE = 96;
const REREAD_AFTER_MS = 7 * 24 * 3_600_000;
const RETRY_AFTER_MS = 3_600_000;
const DATA_URI = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+={0,2})$/u;

export function publicAppIconFetch(isPublicAddress: (address: string) => boolean): AppIconFetch {
  return async (url, signal) =>
    (await publicFetch(url.href, {
      signal,
      redirect: "error",
      dispatcher: createPublicWebDispatcher({
        allowedTargets: [`${url.hostname}:${url.port || "443"}`],
        isPublicAddress,
      }),
    })) as unknown as Response;
}

function imageType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return undefined;
}

async function boundedBody(response: Response, maximum: number): Promise<Buffer | undefined> {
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
  }
  return Buffer.concat(chunks);
}

function side(icon: AppIcon): number {
  const sides = (icon.sizes ?? []).map((size) => Number.parseInt(size, 10) || 0);
  return Math.max(0, ...sides);
}

function byCrispness(left: AppIcon, right: AppIcon): number {
  const [a, b] = [side(left), side(right)];
  if (a >= CRISP_SIDE && b >= CRISP_SIDE) return a - b;
  return b - a;
}

async function readImage(icon: AppIcon, fetchIcon: AppIconFetch): Promise<string | undefined> {
  let bytes: Buffer | undefined;
  const inline = DATA_URI.exec(icon.src);
  if (inline?.[1] !== undefined) {
    bytes = Buffer.from(inline[1], "base64");
  } else {
    if (!URL.canParse(icon.src)) return undefined;
    const url = new URL(icon.src);
    if (url.protocol !== "https:") return undefined;
    try {
      bytes = await boundedBody(
        await fetchIcon(url, AbortSignal.timeout(READ_TIMEOUT_MS)),
        IMAGE_BYTES_MAXIMUM,
      );
    } catch {
      return undefined;
    }
  }
  if (!bytes || bytes.length > IMAGE_BYTES_MAXIMUM) return undefined;
  const type = imageType(bytes);
  return type === undefined ? undefined : `data:${type};base64,${bytes.toString("base64")}`;
}

async function firstImage(
  icons: readonly AppIcon[],
  fetchIcon: AppIconFetch,
): Promise<string | null> {
  for (const icon of [...icons].sort(byCrispness)) {
    const image = await readImage(icon, fetchIcon);
    if (image !== undefined) return image;
  }
  return null;
}

export async function readAppMark(
  icons: readonly AppIcon[],
  fetchIcon: AppIconFetch,
): Promise<{ readonly light: string | null; readonly dark: string | null }> {
  const drawable = icons.filter(({ mimeType }) => mimeType !== "image/svg+xml");
  const themed = (theme: string) => drawable.filter((icon) => icon.theme === theme);
  const plain = drawable.filter(({ theme }) => theme !== "light" && theme !== "dark");
  const dark = await firstImage(themed("dark"), fetchIcon);
  const light =
    (await firstImage(themed("light"), fetchIcon)) ?? (await firstImage(plain, fetchIcon)) ?? dark;
  return { light, dark: dark === light ? null : dark };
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
  const { icons } = JSON.parse(body.toString("utf8")) as { readonly icons?: unknown };
  if (!Array.isArray(icons)) return [];
  return icons.flatMap((icon: Record<string, unknown> | null) => {
    const src = icon?.["src"];
    if (typeof src !== "string" || !URL.canParse(src, manifest.href)) return [];
    const { type, sizes } = icon as Record<string, unknown>;
    return [
      {
        src: new URL(src, manifest).href,
        ...(typeof type === "string" ? { mimeType: type } : {}),
        ...(typeof sizes === "string" ? { sizes: sizes.split(" ") } : {}),
      },
    ];
  });
}

export interface AppConnectionProfilesOptions {
  readonly scope: AppConnectionScope;
  readonly store: Pick<AppConnectionStorePort, "listProfiles" | "saveProfile">;
  readonly fetchIcon: AppIconFetch;
  readonly now: () => string;
  readonly onFailure?: (failure: { readonly app: string; readonly reason: string }) => void;
}

export class AppConnectionProfiles {
  readonly #options: AppConnectionProfilesOptions;
  readonly #tried = new Map<string, number>();
  readonly #running = new Map<string, Promise<void>>();

  constructor(options: AppConnectionProfilesOptions) {
    this.#options = options;
  }

  async known(): Promise<ReadonlyMap<string, AppConnectionProfile>> {
    const { scope, store } = this.#options;
    return new Map((await store.listProfiles(scope)).map((profile) => [profile.name, profile]));
  }

  refresh(
    name: string,
    known: AppConnectionProfile | undefined,
    read: (fetchIcon: AppIconFetch) => Promise<AppProfileReading | undefined>,
  ): void {
    const now = Date.parse(this.#options.now());
    if (known && now - Date.parse(known.readAt) < REREAD_AFTER_MS) return;
    if (this.#running.has(name)) return;
    if (now - (this.#tried.get(name) ?? Number.NEGATIVE_INFINITY) < RETRY_AFTER_MS) return;
    this.#tried.set(name, now);
    const work = this.#read(name, read)
      .catch((error: unknown) => {
        this.#options.onFailure?.({
          app: name,
          reason: `profile_failed:${error instanceof Error ? error.name : "unknown"}`,
        });
      })
      .finally(() => {
        this.#running.delete(name);
      });
    this.#running.set(name, work);
  }

  forget(name: string): void {
    this.#tried.delete(name);
  }

  async settled(): Promise<void> {
    await Promise.all(this.#running.values());
  }

  async #read(
    name: string,
    read: (fetchIcon: AppIconFetch) => Promise<AppProfileReading | undefined>,
  ): Promise<void> {
    const { scope, store, fetchIcon, now } = this.#options;
    const reading = await read(fetchIcon);
    if (!reading) return;
    const mark = await readAppMark(reading.icons, fetchIcon);
    await store.saveProfile({
      ...scope,
      profile: { name, canChange: reading.canChange, ...mark, readAt: now() },
    });
  }
}
