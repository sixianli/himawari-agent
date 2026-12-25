import { access, cp, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { cookieApplies, cookieDomain, cookieKey, isLive, underDomain } from "./browser-sign-in.mjs";

const DATABASES = path.join("Default", "IndexedDB");
const DATABASE_FOLDER = /^https?_(.+)_\d+\.indexeddb\.(?:leveldb|blob)$/;

const readStored = () => Object.entries(localStorage);

const writeStored = (entries) => {
  for (const [name, value] of entries) localStorage.setItem(name, value);
};

const isThere = (file) =>
  access(file).then(
    () => true,
    () => false,
  );

async function onBlankPageOf(context, host, work) {
  const page = await context.newPage();
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setBypassServiceWorker", { bypass: true });
    await page.route("**", (route) => route.fulfill({ contentType: "text/html", body: "" }));
    await page.goto(`https://${host}/`, { waitUntil: "commit" });
    return await work(page);
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function carryStorage(from, to, host) {
  const left = await onBlankPageOf(from, host, (page) => page.evaluate(readStored));
  if (left.length === 0) return true;
  const arrived = new Map(
    await onBlankPageOf(to, host, async (page) => {
      await page.evaluate(writeStored, left);
      return page.evaluate(readStored);
    }),
  );
  return left.every(([name, value]) => arrived.get(name) === value);
}

async function carryCookies(from, to, stays) {
  const carried = (await from.cookies()).filter((cookie) => !stays(cookie));
  for (const cookie of carried) await to.addCookies([cookie]).catch(() => undefined);
  const now = new Map((await to.cookies()).map((cookie) => [cookieKey(cookie), cookie.value]));
  return carried.filter((cookie) => isLive(cookie) && now.get(cookieKey(cookie)) !== cookie.value)
    .length;
}

export async function carryDatabases(from, to) {
  const folders = await readdir(path.join(from, DATABASES)).catch(() => []);
  const there = new Set(
    (await readdir(path.join(to, DATABASES)).catch(() => [])).map(
      (folder) => DATABASE_FOLDER.exec(folder)?.[1],
    ),
  );
  for (const folder of folders) {
    const host = DATABASE_FOLDER.exec(folder)?.[1];
    if (host !== undefined && !there.has(host))
      await cp(path.join(from, DATABASES, folder), path.join(to, DATABASES, folder), {
        recursive: true,
      });
  }
}

export const leftOver = (directory) => `${directory}.left`;

export async function moveIn({ from, to, place, signedInSites }) {
  if (!(await isThere(from.directory))) return null;
  await to.open(place);
  await from.open();
  const siteOf = await signedInSites(to.context);
  const { sites, tabs } = await from.kept();
  const hosts = Object.keys(sites);
  const signedIn = hosts.filter((host) => siteOf(host) !== null);
  const cookiesMissing = await carryCookies(
    from.context,
    to.context,
    (cookie) =>
      siteOf(cookieDomain(cookie)) !== null ||
      signedIn.some(
        (host) => cookieApplies(cookie, host) || underDomain(cookieDomain(cookie), host),
      ),
  );
  const storageMissing = [];
  for (const host of hosts)
    if (
      !signedIn.includes(host) &&
      !(await carryStorage(from.context, to.context, host).catch(() => false))
    )
      storageMissing.push(host);
  await to.takeIn({ sites, tabs });
  const whole = cookiesMissing === 0 && storageMissing.length === 0 && signedIn.length === 0;
  if (whole) await from.wipe();
  else {
    await from.close();
    await rm(leftOver(from.directory), { recursive: true, force: true });
    await rename(from.directory, leftOver(from.directory));
  }
  return {
    sites: hosts.length,
    cookiesMissing,
    storageMissing: storageMissing.length,
    signedInAlready: signedIn.length,
    oldCopy: whole ? "deleted" : "kept",
  };
}
