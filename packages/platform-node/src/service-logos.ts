import { getDomain } from "tldts";
import {
  type AppConnectionProfiles,
  type AppIconFetch,
  readAppMark,
} from "./app-connection-profiles.js";
import { appWebsites, connectionMark } from "./app-connections.js";
import type {
  DeviceConnection,
  DeviceServiceLogosPort,
  OutsideService,
  ServiceLogo,
} from "./device-api-routes.js";

const WAIT_MS = 8_000;
const KEPT_MS = 24 * 3_600_000;
const MISSED_KEPT_MS = 3_600_000;
const SITES_MAXIMUM = 200;
const SITES_AT_ONCE = 3;

export interface ChatAppIdentity {
  readonly name: string;
  readonly title: string;
  readonly website: string;
}

export interface ServiceLogosOptions {
  readonly profiles: Pick<AppConnectionProfiles, "known" | "refresh" | "read">;
  readonly chatApps: readonly ChatAppIdentity[];
  readonly fetchIcon: AppIconFetch;
  readonly nowMs: () => number;
  readonly waitMs?: number;
}

interface SiteLogo {
  readonly readAt: number;
  readonly logo: DeviceConnection["mark"];
}

const websitesOf = (address: string, names: readonly string[]) =>
  appWebsites({ websiteUrls: [], serverUrl: address, signInUrls: [], names });

export class ServiceLogos implements DeviceServiceLogosPort {
  readonly #options: ServiceLogosOptions;
  readonly #sites = new Map<string, SiteLogo>();
  readonly #reading = new Map<string, Promise<void>>();
  readonly #queue: (() => void)[] = [];
  #free = SITES_AT_ONCE;

  constructor(options: ServiceLogosOptions) {
    this.#options = options;
  }

  async read(service: OutsideService): Promise<ServiceLogo> {
    if (service.kind === "site") return this.#site(service.host);
    const { profiles } = this.#options;
    if (service.kind === "app")
      return { logo: connectionMark((await profiles.known()).get(service.name)), pending: false };
    const app = this.#options.chatApps.find(({ name }) => name === service.name);
    if (!app) return { logo: null, pending: false };
    const key = `chat_${app.name}`;
    const known = (await profiles.known()).get(key);
    profiles.refresh(key, known, async () => ({
      icons: [],
      canChange: null,
      names: [app.title],
      websites: websitesOf(app.website, [app.title]),
    }));
    const kept = connectionMark(known);
    if (kept) return { logo: kept, pending: false };
    const pending = await this.#stillRunning(profiles.read(key));
    return { logo: connectionMark((await profiles.known()).get(key)), pending };
  }

  async #site(host: string): Promise<ServiceLogo> {
    const kept = this.#sites.get(host);
    const keptFor = kept?.logo ? KEPT_MS : MISSED_KEPT_MS;
    if (kept && this.#options.nowMs() - kept.readAt < keptFor)
      return { logo: kept.logo, pending: false };
    let reading = this.#reading.get(host);
    if (!reading) {
      reading = this.#readSite(host).finally(() => this.#reading.delete(host));
      this.#reading.set(host, reading);
    }
    const pending = await this.#stillRunning(reading);
    return { logo: this.#sites.get(host)?.logo ?? null, pending };
  }

  async #readSite(host: string): Promise<void> {
    if (this.#free === 0) await new Promise<void>((resolve) => this.#queue.push(resolve));
    else this.#free -= 1;
    try {
      const { light, dark } = await this.#siteMark(host);
      this.#sites.delete(host);
      this.#sites.set(host, {
        readAt: this.#options.nowMs(),
        logo: light === null ? null : { light, dark },
      });
      for (const oldest of this.#sites.keys()) {
        if (this.#sites.size <= SITES_MAXIMUM) break;
        this.#sites.delete(oldest);
      }
    } finally {
      const next = this.#queue.shift();
      if (next) next();
      else this.#free += 1;
    }
  }

  async #siteMark(host: string) {
    const { fetchIcon } = this.#options;
    const websites = websitesOf(`https://${host}/`, []);
    const shown = await readAppMark([], fetchIcon, websites);
    const brand = getDomain(host)?.split(".")[0];
    return shown.light !== null || brand === undefined
      ? shown
      : readAppMark([], fetchIcon, websites, [brand], false);
  }

  async #stillRunning(work: Promise<void>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>((resolve) => {
      timer = setTimeout(resolve, this.#options.waitMs ?? WAIT_MS, true);
    });
    try {
      return await Promise.race([work.then(() => false as const), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
