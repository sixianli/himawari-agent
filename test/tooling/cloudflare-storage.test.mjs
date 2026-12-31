import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const here = path.resolve(import.meta.dirname, "../../scripts");
const script = path.join(here, "operations/backup/cloudflare-storage.mjs");
const settings = JSON.parse(
  readFileSync(path.join(here, "operations/backup/cloudflare-storage.json"), "utf8"),
);
const { accountId } = JSON.parse(
  readFileSync(path.join(here, "mail/cloudflare-mail.json"), "utf8"),
);
const home = `/accounts/${accountId}`;
const lockedBucket = `${home}/r2/buckets/${settings.locked.bucket}`;
const followBucket = `${home}/r2/buckets/${settings.follow.bucket}`;
const DAY = 86_400;
const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()();
});

async function cloudflareAccount({ serverKeyChangesLocks = false } = {}) {
  const buckets = new Map();
  const tokens = new Map([["setup", { name: "himawari-backup-setup", value: "setup-value" }]]);
  const changes = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const route = new URL(request.url, "http://x").pathname.replace("/client/v4", "");
    const reply = (status, result) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ success: status < 400, errors: [], result }));
    };
    const asked = request.headers.authorization?.replace("Bearer ", "");
    const [id, holder] = [...tokens].find(([, { value }]) => value === asked) ?? [];
    if (!holder) return reply(401);
    if (route === `${home}/tokens/verify`) return reply(200, { id, status: "active" });
    if (id !== "setup" && !serverKeyChangesLocks) return reply(403);
    if (request.method !== "GET") changes.push(`${id} ${request.method} ${route}`);
    if (route === `${home}/tokens/permission_groups`)
      return reply(200, [
        { id: "admin", name: "Workers R2 Storage Write" },
        { id: "objects", name: "Workers R2 Storage Bucket Item Write" },
      ]);
    if (route === `${home}/tokens` && request.method === "GET")
      return reply(
        200,
        [...tokens].map(([token, { name }]) => ({ id: token, name })),
      );
    if (route === `${home}/tokens` && request.method === "POST") {
      const made = { id: `server${tokens.size}`, value: `server-value-${tokens.size}` };
      tokens.set(made.id, { ...body, value: made.value });
      return reply(200, made);
    }
    if (route.startsWith(`${home}/tokens/`) && request.method === "DELETE")
      return reply(tokens.delete(route.split("/").at(-1)) ? 200 : 404, {});
    if (route === `${home}/r2/buckets` && request.method === "POST") {
      buckets.set(body.name, { hint: body.locationHint, lock: [], lifecycle: [] });
      return reply(200, {});
    }
    const [, name, part] = /\/r2\/buckets\/([^/]+)(?:\/(\w+))?$/u.exec(route) ?? [];
    const bucket = buckets.get(name);
    if (!bucket) return reply(404);
    if (part && request.method === "PUT") bucket[part] = body.rules;
    return reply(200, part ? { rules: bucket[part] } : { name });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((done) => server.close(done)));
  const directory = mkdtempSync(path.join(os.tmpdir(), "himawari-cloudflare-storage-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const keyFile = (name) => path.join(directory, name);
  const run = (...args) =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [script, ...args],
        {
          env: {
            PATH: process.env.PATH,
            CLOUDFLARE_BACKUP_SETUP_TOKEN: "setup-value",
            CLOUDFLARE_KEY_WAIT_MS: "1",
            CLOUDFLARE_API_BASE: `http://127.0.0.1:${server.address().port}/client/v4`,
          },
        },
        (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout + stderr }),
      );
    });
  return { buckets, tokens, changes, keyFile, run };
}

describe("[ADR-0441] the locked storage on Cloudflare", () => {
  it("makes both buckets, locks every part restic must never lose for 28 days and lets restic drop its own locks", async () => {
    const account = await cloudflareAccount();
    const { code, out } = await account.run("open");
    expect(out).toContain("STORAGE_RESULT passed open");
    expect(code).toBe(0);
    const { lock, lifecycle } = account.buckets.get(settings.locked.bucket);
    expect(lock).toHaveLength(settings.locked.repositories * settings.locked.lockedParts.length);
    expect(new Set(lock.map(({ condition }) => condition.maxAgeSeconds))).toEqual(
      new Set([28 * DAY]),
    );
    expect(
      lock.filter(({ prefix }) => prefix.startsWith("0/")).map(({ prefix }) => prefix),
    ).toEqual(["0/config", "0/data/", "0/index/", "0/keys/", "0/snapshots/", "0/probe/"]);
    expect(lock.some(({ prefix }) => prefix.includes("locks"))).toBe(false);
    expect(lifecycle[0].deleteObjectsTransition.condition).toEqual({
      type: "Age",
      maxAge: 28 * DAY,
    });
    expect(account.buckets.get(settings.follow.bucket)).toMatchObject({ lock: [], lifecycle: [] });

    const before = account.changes.length;
    expect((await account.run("open")).code).toBe(0);
    expect((await account.run("check")).code).toBe(0);
    expect(account.changes).toHaveLength(before);
  });

  it("REVERSE: never replaces locks somebody already set and stops when they differ", async () => {
    const account = await cloudflareAccount();
    await account.run("open");
    const bucket = account.buckets.get(settings.locked.bucket);
    bucket.lock = [{ ...bucket.lock[0], condition: { type: "Age", maxAgeSeconds: DAY } }];
    for (const mode of ["open", "check"]) {
      const { code, out } = await account.run(mode);
      expect(code).toBe(1);
      expect(out).toMatch(/STORAGE_RESULT failed LOCKS_/u);
    }
    expect(bucket.lock).toHaveLength(1);
  });

  it("makes a key for these two buckets only, checks it cannot change the locks, and revokes the older key and the setup key", async () => {
    const account = await cloudflareAccount();
    await account.run("open");
    const [first, second] = ["first", "second"].map(account.keyFile);
    expect((await account.run("key", first)).code).toBe(0);
    const { code, out } = await account.run("key", second);
    expect(code).toBe(0);
    expect(out).toContain("STORAGE_KEY_LIMITED");
    expect(statSync(second).mode & 0o777).toBe(0o600);
    const key = JSON.parse(readFileSync(second, "utf8"));
    const { policies, value } = account.tokens.get(key.accessKeyId);
    expect(key).toEqual({
      accountId,
      accessKeyId: key.accessKeyId,
      secretAccessKey: createHash("sha256").update(value).digest("hex"),
    });
    expect(policies).toEqual([
      {
        effect: "allow",
        permission_groups: [{ id: "objects" }],
        resources: Object.fromEntries(
          [lockedBucket, followBucket].map((bucket) => [
            `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket.split("/").at(-1)}`,
            "*",
          ]),
        ),
      },
    ]);
    expect(out).not.toContain(value);
    expect(out).not.toContain(key.secretAccessKey);
    expect((await account.run("finish", second)).code).toBe(0);
    expect([...account.tokens.keys()]).toEqual([key.accessKeyId]);
  });

  it("REVERSE: hands out no key that could change the locks", async () => {
    const account = await cloudflareAccount({ serverKeyChangesLocks: true });
    await account.run("open");
    const { code, out } = await account.run("key", account.keyFile("key"));
    expect(code).toBe(1);
    expect(out).toContain("STORAGE_RESULT failed SERVER_KEY_CAN_CHANGE_LOCK");
    expect(() => statSync(account.keyFile("key"))).toThrow();
  });

  it("REVERSE: revokes nothing when the key on file is not one of the account's keys", async () => {
    const account = await cloudflareAccount();
    await account.run("open");
    await account.run("key", account.keyFile("key"));
    account.tokens.delete(JSON.parse(readFileSync(account.keyFile("key"), "utf8")).accessKeyId);
    const { code, out } = await account.run("finish", account.keyFile("key"));
    expect(code).toBe(1);
    expect(out).toContain("STORAGE_RESULT failed SERVER_KEY_NOT_LISTED");
    expect(account.tokens.has("setup")).toBe(true);
  });
});
