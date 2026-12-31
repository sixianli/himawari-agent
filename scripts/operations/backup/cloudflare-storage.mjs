#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { CloudflareFailure, cloudflare, fail, plain } from "../../cloudflare-api.mjs";

const { call, must } = cloudflare("CLOUDFLARE_BACKUP_SETUP_TOKEN");
const [mode = "check", keyFile] = process.argv.slice(2);
const here = import.meta.dirname;
const read = (file) => JSON.parse(readFileSync(path.join(here, file), "utf8"));
const { locked, follow, locationHint, serverToken } = read("cloudflare-storage.json");
const { accountId } = read("../../mail/cloudflare-mail.json");
const account = `/accounts/${accountId}`;
const DAY = 86_400;
const OBJECTS_WRITE = "Workers R2 Storage Bucket Item Write";
const NOT_THERE = 404;
const REFUSED = [401, 403];
const KEY_SETTLES_WITHIN_TRIES = 12;
const KEY_SETTLES_WAIT = Number(process.env.CLOUDFLARE_KEY_WAIT_MS ?? 5_000);

const lockSeconds = locked.lockDays * DAY;
const wantedLocks = Array.from({ length: locked.repositories }, (_, repository) =>
  locked.lockedParts.map((part) => ({
    id: `r${repository}-${part.replace("/", "")}`,
    enabled: true,
    prefix: `${repository}/${part}`,
    condition: { type: "Age", maxAgeSeconds: lockSeconds },
  })),
).flat();
const wantedExpiry = [
  {
    id: "expire-when-unlocked",
    enabled: true,
    conditions: { prefix: "" },
    deleteObjectsTransition: { condition: { type: "Age", maxAge: lockSeconds } },
    abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: DAY } },
  },
];

const lockLine = ({ enabled, prefix, condition }) =>
  `${prefix} ${enabled} ${condition?.type} ${condition?.maxAgeSeconds}`;
const expiryLine = ({ enabled, conditions, deleteObjectsTransition }) =>
  `${conditions?.prefix ?? ""} ${enabled} ${deleteObjectsTransition?.condition?.type} ${deleteObjectsTransition?.condition?.maxAge}`;
const same = (line, wanted, found) =>
  [...wanted].map(line).sort().join("\n") === [...found].map(line).sort().join("\n");

async function bucketExists(name) {
  const answer = await call("GET", `${account}/r2/buckets/${name}`);
  if (!answer.ok && answer.status !== NOT_THERE)
    fail(`BUCKET_READ ${answer.status} ${answer.codes}`);
  return answer.ok;
}

const locksOf = async () =>
  (await must("LOCKS_READ", "GET", `${account}/r2/buckets/${locked.bucket}/lock`)).rules ?? [];
const expiryOf = async (bucket) =>
  (
    (await must("EXPIRY_READ", "GET", `${account}/r2/buckets/${bucket}/lifecycle`)).rules ?? []
  ).filter((rule) => rule.deleteObjectsTransition);

async function check() {
  for (const name of [locked.bucket, follow.bucket])
    if (!(await bucketExists(name))) fail(`BUCKET_MISSING ${name}`);
  if (!same(lockLine, wantedLocks, await locksOf())) fail("LOCKS_DIFFER");
  if (!same(expiryLine, wantedExpiry, await expiryOf(locked.bucket))) fail("EXPIRY_DIFFERS");
  if ((await expiryOf(follow.bucket)).length > 0) fail("FOLLOW_EXPIRY_NOT_EXPECTED");
  console.log(`STORAGE_LOCKED rules=${wantedLocks.length} days=${locked.lockDays}`);
}

async function open() {
  for (const name of [locked.bucket, follow.bucket]) {
    if (await bucketExists(name)) {
      console.log(`STORAGE_BUCKET ${name} already_there`);
      continue;
    }
    await must("BUCKET_CREATE", "POST", `${account}/r2/buckets`, { name, locationHint });
    console.log(`STORAGE_BUCKET ${name} created`);
  }
  const kept = await locksOf();
  if (!same(lockLine, wantedLocks, kept)) {
    if (kept.length > 0) fail("LOCKS_ALREADY_THERE_AND_DIFFERENT");
    await must("LOCKS_WRITE", "PUT", `${account}/r2/buckets/${locked.bucket}/lock`, {
      rules: wantedLocks,
    });
  }
  if (!same(expiryLine, wantedExpiry, await expiryOf(locked.bucket)))
    await must("EXPIRY_WRITE", "PUT", `${account}/r2/buckets/${locked.bucket}/lifecycle`, {
      rules: wantedExpiry,
    });
  await check();
}

async function cannotChangeLocks(token) {
  const server = cloudflare("SERVER_KEY", token);
  for (let tried = 1; ; tried += 1) {
    const seen = await server.call("GET", `${account}/tokens/verify`);
    if (seen.ok && seen.result?.status === "active") break;
    if (tried === KEY_SETTLES_WITHIN_TRIES) fail(`SERVER_KEY_NOT_ACTIVE ${seen.status}`);
    await setTimeout(KEY_SETTLES_WAIT);
  }
  const bucket = `${account}/r2/buckets/${locked.bucket}`;
  for (const [route, rules] of [
    ["lock", wantedLocks],
    ["lifecycle", wantedExpiry],
  ]) {
    const answer = await server.call("PUT", `${bucket}/${route}`, { rules });
    if (!REFUSED.includes(answer.status)) fail(`SERVER_KEY_CAN_CHANGE_${route.toUpperCase()}`);
  }
  console.log("STORAGE_KEY_LIMITED the server key was refused when it tried to change the locks");
}

const tokens = async () =>
  (await must("TOKENS_READ", "GET", `${account}/tokens?per_page=50`)).filter(
    ({ name }) => name === serverToken,
  );

async function makeServerKey() {
  if (!keyFile) fail("KEY_FILE_NOT_GIVEN");
  await check();
  const groups = await must("PERMISSIONS_READ", "GET", `${account}/tokens/permission_groups`);
  const group = groups.find(({ name }) => name === OBJECTS_WRITE);
  if (!group) fail("PERMISSION_NOT_FOUND");
  const made = await must("KEY_CREATE", "POST", `${account}/tokens`, {
    name: serverToken,
    policies: [
      {
        effect: "allow",
        permission_groups: [{ id: group.id }],
        resources: Object.fromEntries(
          [locked.bucket, follow.bucket].map((bucket) => [
            `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`,
            "*",
          ]),
        ),
      },
    ],
  });
  const secretAccessKey = createHash("sha256").update(made.value).digest("hex");
  for (const secret of [made.value, secretAccessKey])
    if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${secret}`);
  await cannotChangeLocks(made.value);
  writeFileSync(keyFile, JSON.stringify({ accountId, accessKeyId: made.id, secretAccessKey }), {
    mode: 0o600,
    flag: "wx",
  });
  console.log("STORAGE_KEY made for the two backup buckets only");
}

async function finish() {
  if (!keyFile) fail("KEY_FILE_NOT_GIVEN");
  const { accessKeyId } = JSON.parse(readFileSync(keyFile, "utf8"));
  const listed = await tokens();
  if (!listed.some(({ id }) => id === accessKeyId)) fail("SERVER_KEY_NOT_LISTED");
  for (const { id } of listed)
    if (id !== accessKeyId) await must("OLD_KEY_REVOKE", "DELETE", `${account}/tokens/${id}`);
  console.log(`STORAGE_OLD_KEYS revoked=${listed.length - 1}`);
  const { id } = await must("SETUP_KEY_READ", "GET", `${account}/tokens/verify`);
  await must("SETUP_KEY_REVOKE", "DELETE", `${account}/tokens/${id}`);
  console.log("STORAGE_SETUP_KEY revoked");
}

const modes = { check, open, key: makeServerKey, finish };
try {
  if (!process.env.CLOUDFLARE_BACKUP_SETUP_TOKEN?.trim()) fail("SETUP_KEY_MISSING");
  if (!Object.hasOwn(modes, mode)) fail(`MODE_UNKNOWN ${plain(mode)}`);
  await modes[mode]();
  console.log(`STORAGE_RESULT passed ${mode}`);
} catch (error) {
  console.log(
    `STORAGE_RESULT failed ${error instanceof CloudflareFailure ? error.message : `UNEXPECTED ${plain(error?.name)}`}`,
  );
  process.exitCode = 1;
}
