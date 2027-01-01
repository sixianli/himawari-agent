import { spawnSync } from "node:child_process";
import { createCipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COST = { N: 1024, r: 8, p: 1 };
const PRIME = (1n << 130n) - 5n;
const CLAMP = 0x0ffffffc0ffffffc0ffffffc0fffffffn;
const CHUNKER_POLYNOMIAL = "3da3358b4dc173";

const littleEndian = (bytes) => BigInt(`0x${Buffer.from(bytes).reverse().toString("hex")}`);

function poly1305(message, r, pad) {
  let sum = 0n;
  for (let start = 0; start < message.length; start += 16)
    sum =
      ((sum + littleEndian(Buffer.concat([message.subarray(start, start + 16), Buffer.of(1)]))) *
        (littleEndian(r) & CLAMP)) %
      PRIME;
  const tag = (sum + littleEndian(pad)) & ((1n << 128n) - 1n);
  return Buffer.from(tag.toString(16).padStart(32, "0"), "hex").reverse();
}

function seal(key, text) {
  const nonce = randomBytes(16);
  const stream = createCipheriv("aes-256-ctr", key.subarray(0, 32), nonce);
  const sealed = Buffer.concat([stream.update(text), stream.final()]);
  const block = createCipheriv("aes-128-ecb", key.subarray(32, 48), null).setAutoPadding(false);
  const pad = Buffer.concat([block.update(nonce), block.final()]);
  return Buffer.concat([nonce, sealed, poly1305(sealed, key.subarray(48, 64), pad)]);
}

export function writeEmptyRepository(directory, password) {
  const master = randomBytes(64);
  const salt = randomBytes(64);
  const unlocked = JSON.stringify({
    mac: {
      k: master.subarray(32, 48).toString("base64"),
      r: master.subarray(48, 64).toString("base64"),
    },
    encrypt: master.subarray(0, 32).toString("base64"),
  });
  const key = JSON.stringify({
    created: new Date().toISOString(),
    username: "test",
    hostname: "test",
    kdf: "scrypt",
    ...COST,
    salt: salt.toString("base64"),
    data: seal(scryptSync(password, salt, 64, COST), unlocked).toString("base64"),
  });
  for (const part of ["data", "index", "keys", "locks", "snapshots"])
    mkdirSync(path.join(directory, part), { recursive: true });
  writeFileSync(path.join(directory, "keys", createHash("sha256").update(key).digest("hex")), key);
  writeFileSync(
    path.join(directory, "config"),
    seal(
      master,
      JSON.stringify({
        version: 2,
        id: randomBytes(32).toString("hex"),
        chunker_polynomial: CHUNKER_POLYNOMIAL,
      }),
    ),
  );
}

export function quickRestic(restic) {
  const directory = path.join(os.tmpdir(), "himawari-quick-restic");
  const program = path.join(directory, "restic");
  const text = `#!/bin/sh\n[ "$*" = init ] && exec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "${restic}"\nexec "${restic}" "$@"\n`;
  if (existsSync(program) && readFileSync(program, "utf8") === text) return program;
  mkdirSync(directory, { recursive: true });
  const fresh = path.join(directory, `restic-${process.pid}`);
  writeFileSync(fresh, text, { mode: 0o755 });
  renameSync(fresh, program);
  return program;
}

function init(restic) {
  const place = process.env.RESTIC_REPOSITORY;
  const remote = place.startsWith("rclone:") ? place.slice("rclone:".length) : undefined;
  const taken = remote
    ? spawnSync("rclone", ["lsf", remote], { encoding: "utf8" }).stdout !== ""
    : existsSync(path.join(place, "config"));
  if (taken) return spawnSync(restic, ["init"], { stdio: "inherit" }).status;
  const made = mkdtempSync(path.join(os.tmpdir(), "quick-restic-"));
  try {
    writeEmptyRepository(made, readFileSync(process.env.RESTIC_PASSWORD_FILE, "utf8").trim());
    if (!remote) {
      cpSync(made, place, { recursive: true });
      return 0;
    }
    return spawnSync("rclone", ["copy", made, remote], { stdio: "inherit" }).status;
  } finally {
    rmSync(made, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = init(process.argv[2]);
