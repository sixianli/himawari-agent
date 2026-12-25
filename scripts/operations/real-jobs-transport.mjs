import {
  constants,
  createCipheriv,
  createDecipheriv,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SEAL = {
  padding: constants.RSA_PKCS1_OAEP_PADDING,
  oaepHash: "sha256",
};
const CIPHER = "aes-256-gcm";
const PUBLIC_KEY = path.join(path.dirname(fileURLToPath(import.meta.url)), "eval-record.pub.pem");

export function sealRealJobs(text, publicKeyPem) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, key, iv);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.from(
    JSON.stringify({
      key: publicEncrypt({ key: publicKeyPem, ...SEAL }, key).toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      body: body.toString("base64"),
    }),
  ).toString("base64");
}

export function openRealJobs(token, privateKeyPem) {
  const sealed = JSON.parse(Buffer.from(token.trim(), "base64").toString("utf8"));
  const part = (name) => Buffer.from(String(sealed[name]), "base64");
  const key = privateDecrypt({ key: privateKeyPem, ...SEAL }, part("key"));
  const decipher = createDecipheriv(CIPHER, key, part("iv"), { authTagLength: 16 });
  decipher.setAuthTag(part("tag"));
  return Buffer.concat([decipher.update(part("body")), decipher.final()]).toString("utf8");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, keyFile = PUBLIC_KEY] = process.argv.slice(2);
  const input = readFileSync(0, "utf8");
  try {
    if (command === "seal") console.log(sealRealJobs(input, readFileSync(keyFile, "utf8")));
    else if (command === "open")
      process.stdout.write(openRealJobs(input, readFileSync(keyFile, "utf8")));
    else throw new Error();
  } catch {
    console.error(
      "REAL_JOBS_TRANSPORT_FAILED 用法：seal|open [钥匙文件] < 清单；或者密文和钥匙对不上",
    );
    process.exit(2);
  }
}
