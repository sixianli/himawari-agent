import { readFile, writeFile } from "node:fs/promises";

export const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const PASSING_COOKIE_SECONDS = 24 * 60 * 60;
const SECRET_FIELD_FOCUSED = `(() => {
  const field = document.activeElement;
  return field?.tagName === "INPUT" && (field.type === "password" || /(^|\\s)(one-time-code|current-password|new-password)(\\s|$)/.test(field.autocomplete ?? ""));
})()`;

export function cookieDomain(cookie) {
  return cookie.domain.replace(/^\./, "").toLowerCase();
}

export function underDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

export function cookieApplies(cookie, host) {
  return cookie.domain.startsWith(".")
    ? underDomain(host, cookieDomain(cookie))
    : host === cookieDomain(cookie);
}

export const cookieKey = ({ name, domain, path, partitionKey }) =>
  JSON.stringify([name, domain, path, partitionKey ?? null]);

export const isLive = ({ expires }, now = Date.now() / 1000) => expires === -1 || expires > now;

const staysAWhile = ({ expires }) =>
  expires === -1 || expires > Date.now() / 1000 + PASSING_COOKIE_SECONDS;

const shortest = (one, other) => (one === null || other.length < one.length ? other : one);

export class SignIns {
  #file;
  #changing = Promise.resolve();

  constructor(file) {
    this.#file = file;
  }

  async #read() {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(this.#file, "utf8"));
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([host, at]) =>
          HOST_PATTERN.test(host) && typeof at === "string" && !Number.isNaN(Date.parse(at)),
      ),
    );
  }

  #change(update) {
    const changed = this.#changing.then(async () => {
      const before = await this.#read();
      const after = update(before);
      if (JSON.stringify(after) !== JSON.stringify(before))
        await writeFile(this.#file, JSON.stringify(after), { mode: 0o600 });
      return after;
    });
    this.#changing = changed.catch(() => undefined);
    return changed;
  }

  remember(hosts) {
    if (hosts.length === 0) return Promise.resolve();
    const at = new Date().toISOString();
    return this.#change((record) => ({
      ...record,
      ...Object.fromEntries(hosts.map((host) => [host, at])),
    }));
  }

  forget(gone) {
    return this.#change((record) =>
      Object.fromEntries(Object.entries(record).filter(([host]) => !gone(host))),
    );
  }

  async list(context) {
    const live = (await context.cookies()).filter((cookie) => isLive(cookie));
    const record = await this.#change((all) =>
      Object.fromEntries(
        Object.entries(all).filter(([host]) => live.some((cookie) => cookieApplies(cookie, host))),
      ),
    );
    return Object.entries(record)
      .map(([host, signedInAt]) => ({ host, signedInAt }))
      .sort((a, b) => b.signedInAt.localeCompare(a.signedInAt));
  }

  async sites(context) {
    const live = (await context.cookies()).filter((cookie) => isLive(cookie));
    await this.#changing;
    const signedIn = Object.keys(await this.#read()).filter((host) =>
      live.some((cookie) => cookieApplies(cookie, host)),
    );
    return (host) => {
      let site = null;
      for (const known of signedIn) {
        if (known === host) site = shortest(site, host);
        for (const cookie of live)
          if (cookieApplies(cookie, host) && cookieApplies(cookie, known))
            site = shortest(site, cookieDomain(cookie));
      }
      return site;
    };
  }
}

export class OwnerVisit {
  #context;
  #before = new Map();
  #touched = new Set();
  #secrets = new Set();
  #looking = Promise.resolve();

  constructor(context) {
    this.#context = context;
  }

  #look(host) {
    const cookies = this.#context.cookies();
    this.#looking = Promise.all([
      this.#looking,
      cookies
        .then((all) => this.#before.set(host, new Set(all.map(cookieKey))))
        .catch(() => undefined),
    ]);
  }

  arrived(host) {
    if (host !== null && !this.#before.has(host) && !this.#touched.has(host)) this.#look(host);
  }

  touched(host) {
    if (host === null || this.#touched.has(host)) return;
    this.#touched.add(host);
    this.#look(host);
  }

  typed(host, page) {
    if (host === null || this.#secrets.has(host)) return;
    const asked = page.frames().map((frame) =>
      frame
        .evaluate(SECRET_FIELD_FOCUSED)
        .then((secret) => {
          if (secret) this.#secrets.add(host);
        })
        .catch(() => undefined),
    );
    void Promise.all(asked);
  }

  async signedIn() {
    await this.#looking;
    const live = (await this.#context.cookies()).filter((cookie) => isLive(cookie));
    const arrived = [...this.#before].filter(([host, before]) =>
      live.some(
        (cookie) =>
          cookie.httpOnly &&
          staysAWhile(cookie) &&
          cookieApplies(cookie, host) &&
          !before.has(cookieKey(cookie)),
      ),
    );
    return [...new Set([...arrived.map(([host]) => host), ...this.#secrets])];
  }
}
