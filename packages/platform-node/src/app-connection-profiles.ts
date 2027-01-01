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
import { boundedBody, plainName, readPhoneAppIcons, readWebsite } from "./app-website-icons.js";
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
  { own, icons: offered }: { readonly own: boolean; readonly icons: readonly AppIcon[] },
  declared: PictureLook | undefined,
  fetchIcon: AppIconFetch,
): Promise<Mark> {
  const icons = offered.filter((icon) => {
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
  return own ? sharpMark(first, undefined) : NO_MARK;
}

function isNamed(names: readonly string[], site: string, calls: string): boolean {
  return names
    .map(plainName)
    .some((name) => name === site || name === site.split(".")[0] || calls.includes(name));
}

export async function readAppMark(
  icons: readonly AppIcon[],
  fetchIcon: AppIconFetch,
  websites: readonly AppWebsite[] = [],
  names: readonly string[] = [],
  searchesStore = true,
): Promise<Mark & { readonly refused?: boolean }> {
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
  const own = websites.filter((website) => website.own).map(({ url }) => url);
  const phone =
    own.length === 0
      ? undefined
      : await readPhoneAppIcons({ names, websites: own, searchesStore }, fetchIcon);
  const phoneMark = async (icon: AppIcon | undefined) => {
    const file = icon && (await readPicture(icon, fetchIcon));
    return sharpMark(await see(sharp(file)), undefined);
  };
  const named = await phoneMark(phone?.named);
  if (named.light !== null) return named;
  const pages: string[] = [];
  for (const { url, own: isOwn } of websites) {
    if (!isOwn && !look) continue;
    const reading = await readWebsite(url, fetchIcon);
    if (!reading) continue;
    const site = url.hostname.replace(/^www\./u, "");
    const isCompanySite =
      names.length > 0 &&
      pages.some((host) => host.endsWith(`.${site}`)) &&
      !isNamed(names, site, reading.calls);
    if (reading.isPage) pages.push(site);
    const isItsOwn = isOwn && !isCompanySite;
    const found = await websiteMark({ own: isItsOwn, icons: reading.icons }, look, fetchIcon);
    if (found.light !== null) return found;
  }
  const likely = await phoneMark(phone?.likely);
  return phone?.refused && likely.light === null ? { ...likely, refused: true } : likely;
}

function isSharpLogo(logo: string | null): boolean {
  const picture = logo === null ? undefined : pictureInDataUri(logo);
  return picture !== undefined && isSharp(picture);
}

function rereadAfter({ light }: AppConnectionProfile): number {
  if (light === null) return REREAD_WITHOUT_PICTURE_AFTER_MS;
  return isSharpLogo(light) ? REREAD_AFTER_MS : 0;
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
  readonly #refused = new Set<string>();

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
    const wait = known && !this.#refused.has(name) ? rereadAfter(known) : 0;
    if (known && now - Date.parse(known.readAt) < wait) return;
    if (this.#running.has(name)) return;
    if (now - (this.#tried.get(name) ?? Number.NEGATIVE_INFINITY) < RETRY_AFTER_MS) return;
    this.#tried.set(name, now);
    const work = this.#read(name, known, read)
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

  async read(name: string): Promise<void> {
    await this.#running.get(name);
  }

  async settled(): Promise<void> {
    await Promise.all(this.#running.values());
  }

  async #read(
    name: string,
    known: AppConnectionProfile | undefined,
    read: (fetchIcon: AppIconFetch) => Promise<AppProfileReading | undefined>,
  ): Promise<void> {
    const { scope, store, fetchIcon, now } = this.#options;
    const reading = await read(fetchIcon);
    if (!reading) return;
    const { websites, names } = reading;
    const { refused, ...found } = await readAppMark(reading.icons, fetchIcon, websites, names);
    const keepsOld = found.light === null && known !== undefined && isSharpLogo(known.light);
    const mark = keepsOld ? { light: known.light, dark: known.dark } : found;
    if (refused && !keepsOld) this.#refused.add(name);
    else this.#refused.delete(name);
    await store.saveProfile({
      ...scope,
      profile: { name, canChange: reading.canChange, ...mark, readAt: now() },
    });
  }
}
