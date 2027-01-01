import type {
  AppConnectionProfile,
  AppConnectionScope,
  AppConnectionStorePort,
} from "@himawari-agent/application";
import { fetch as publicFetch } from "undici";
import {
  isSharp,
  KEPT_BYTES_MAXIMUM,
  lookAt,
  looksAlike,
  PICTURE_BYTES_MAXIMUM,
  type PictureFile,
  type PictureLook,
  pictureFile,
  pictureInDataUri,
  SHARP_SIDE,
} from "./app-picture.js";
import { boundedBody, readPhoneAppIcon, readWebsiteIcons } from "./app-website-icons.js";
import { createPublicWebDispatcher } from "./public-web-egress.js";

export { readWebManifestIcons } from "./app-website-icons.js";

export interface AppIcon {
  readonly src: string;
  readonly mimeType?: string | undefined;
  readonly sizes?: readonly string[] | undefined;
  readonly theme?: string | undefined;
}

export interface AppWebsite {
  readonly url: URL;
  readonly own: boolean;
}

export interface AppProfileReading {
  readonly icons: readonly AppIcon[];
  readonly canChange: boolean | null;
  readonly websites?: readonly AppWebsite[];
  readonly names?: readonly string[];
}

export type AppIconFetch = (url: URL, signal: AbortSignal) => Promise<Response>;

const READ_TIMEOUT_MS = 10_000;
const WEBSITE_PICTURES_MAXIMUM = 16;
const REREAD_AFTER_MS = 7 * 24 * 3_600_000;
const REREAD_WITHOUT_PICTURE_AFTER_MS = 24 * 3_600_000;
const RETRY_AFTER_MS = 3_600_000;

export function publicAppIconFetch(isPublicAddress: (address: string) => boolean): AppIconFetch {
  return async (url, signal) =>
    (await publicFetch(url.href, {
      signal,
      redirect: "manual",
      dispatcher: createPublicWebDispatcher({
        allowedTargets: [`${url.hostname}:${url.port || "443"}`],
        isPublicAddress,
      }),
    })) as unknown as Response;
}

interface Seen {
  readonly file: PictureFile;
  readonly look: PictureLook | undefined;
}

interface Mark {
  readonly light: string | null;
  readonly dark: string | null;
}

const NO_MARK: Mark = { light: null, dark: null };

function declaredSide(icon: AppIcon): number {
  if (icon.mimeType === "image/svg+xml") return Number.POSITIVE_INFINITY;
  const sides = (icon.sizes ?? []).map((size) =>
    size === "any" ? Number.POSITIVE_INFINITY : Number.parseInt(size, 10) || 0,
  );
  return Math.max(0, ...sides);
}

function byCrispness(left: AppIcon, right: AppIcon): number {
  const [a, b] = [declaredSide(left), declaredSide(right)];
  if (a === b) return 0;
  if (a >= SHARP_SIDE && b >= SHARP_SIDE) return a - b;
  return b - a;
}

async function readPicture(
  icon: AppIcon,
  fetchIcon: AppIconFetch,
): Promise<PictureFile | undefined> {
  const inline = pictureInDataUri(icon.src);
  if (inline) return inline;
  if (!URL.canParse(icon.src)) return undefined;
  const url = new URL(icon.src);
  if (url.protocol !== "https:") return undefined;
  try {
    const bytes = await boundedBody(
      await fetchIcon(url, AbortSignal.timeout(READ_TIMEOUT_MS)),
      PICTURE_BYTES_MAXIMUM,
    );
    return bytes && pictureFile(bytes);
  } catch {
    return undefined;
  }
}

async function bestPicture(
  icons: readonly AppIcon[],
  fetchIcon: AppIconFetch,
): Promise<PictureFile | undefined> {
  let best: PictureFile | undefined;
  for (const icon of [...icons].sort(byCrispness)) {
    const file = await readPicture(icon, fetchIcon);
    if (!file) continue;
    if (isSharp(file)) return file;
    if (!best || file.width > best.width) best = file;
  }
  return best;
}

function shown({ file, look }: Seen): string | null {
  if (file.type === "image/svg+xml" || file.bytes.length > KEPT_BYTES_MAXIMUM || look?.tile)
    return look?.drawn ?? null;
  return `data:${file.type};base64,${file.bytes.toString("base64")}`;
}

async function see(file: PictureFile | undefined): Promise<Seen | undefined> {
  return file && { file, look: await lookAt(file) };
}

function sharpMark(light: Seen | undefined, dark: Seen | undefined): Mark {
  const own = { light: light ? shown(light) : null, dark: dark ? shown(dark) : null };
  if (own.light !== null && own.dark !== null) return own;
  const only = light ?? dark;
  const picture = own.light ?? own.dark;
  if (!only || picture === null) return NO_MARK;
  const opposite = only.look?.opposite ?? null;
  if (opposite === null) return { light: picture, dark: null };
  return only.look?.tone === "dark"
    ? { light: picture, dark: opposite }
    : { light: opposite, dark: picture };
}

async function websiteMark(
  website: AppWebsite,
  declared: PictureLook | undefined,
  fetchIcon: AppIconFetch,
): Promise<Mark> {
  if (!website.own && !declared) return NO_MARK;
  const icons = (await readWebsiteIcons(website.url, fetchIcon)).filter((icon) => {
    const side = declaredSide(icon);
    return side === 0 || side >= SHARP_SIDE;
  });
  let first: Seen | undefined;
  for (const icon of icons.slice(0, WEBSITE_PICTURES_MAXIMUM)) {
    const file = await readPicture(icon, fetchIcon);
    if (!file || !isSharp(file)) continue;
    const seen: Seen = { file, look: await lookAt(file) };
    if (declared && seen.look && looksAlike(declared, seen.look)) return sharpMark(seen, undefined);
    if (shown(seen) !== null) first ??= seen;
  }
  return website.own ? sharpMark(first, undefined) : NO_MARK;
}

export async function readAppMark(
  icons: readonly AppIcon[],
  fetchIcon: AppIconFetch,
  websites: readonly AppWebsite[] = [],
  names: readonly string[] = [],
): Promise<Mark> {
  const themed = (theme: string) => icons.filter((icon) => icon.theme === theme);
  const plain = icons.filter(({ theme }) => theme !== "light" && theme !== "dark");
  const [onLight, onDark, either] = [
    await bestPicture(themed("light"), fetchIcon),
    await bestPicture(themed("dark"), fetchIcon),
    await bestPicture(plain, fetchIcon),
  ];
  const sharp = (file: PictureFile | undefined) => (file && isSharp(file) ? file : undefined);
  const mark = sharpMark(await see(sharp(onLight) ?? sharp(either)), await see(sharp(onDark)));
  if (mark.light !== null) return mark;
  const declared = onLight ?? either ?? onDark;
  const look = declared && (await lookAt(declared));
  for (const website of websites) {
    const found = await websiteMark(website, look, fetchIcon);
    if (found.light !== null) return found;
  }
  for (const { url, own } of websites) {
    const icon = own ? await readPhoneAppIcon(url, names, fetchIcon) : undefined;
    const file = icon && (await readPicture(icon, fetchIcon));
    if (file && isSharp(file)) return sharpMark(await see(file), undefined);
  }
  return NO_MARK;
}

function rereadAfter({ light }: AppConnectionProfile): number {
  if (light === null) return REREAD_WITHOUT_PICTURE_AFTER_MS;
  const picture = pictureInDataUri(light);
  return picture && isSharp(picture) ? REREAD_AFTER_MS : 0;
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
    if (known && now - Date.parse(known.readAt) < rereadAfter(known)) return;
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
    const mark = await readAppMark(reading.icons, fetchIcon, reading.websites, reading.names);
    await store.saveProfile({
      ...scope,
      profile: { name, canChange: reading.canChange, ...mark, readAt: now() },
    });
  }
}
