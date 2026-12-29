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
import { gunzipSync, gzipSync } from "node:zlib";
import {
  CARRIED_SCHEMA,
  RESULT_SCHEMA,
  ROUND_SCHEMA,
  resultProblems,
  VOID_REASONS,
  VOID_SCHEMA,
} from "./suites.mjs";

export const PAYLOAD_LIMIT = 2 * 1024 * 1024;
export const DEFAULT_PUBLIC_KEY = "scripts/operations/eval-record.pub.pem";
const SUITE = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const CARRIED_FIELDS = ["schema", "suite", "commit", "recordedAt", "inputsSha256"];
const VOID_FIELDS = ["schema", "suite", "commit", "recordedAt", "reason"];
const GZIP_MAGIC = 0x1f8b;
const NOTE_FIELDS = ["title", "reason"];

function boundTo(round) {
  return Buffer.from(`${round.suite}\n${round.commit}\n${round.recordedAt}`, "utf8");
}

export function roundProblems(round, { sealed = false } = {}) {
  if (round === null || typeof round !== "object" || Array.isArray(round))
    return ["一轮成绩必须是一个对象"];
  const problems = [];
  const carried = round.schema === CARRIED_SCHEMA;
  const voided = round.schema === VOID_SCHEMA;
  if (!carried && !voided && round.schema !== ROUND_SCHEMA)
    problems.push(`schema 必须是 ${ROUND_SCHEMA}、${CARRIED_SCHEMA} 或 ${VOID_SCHEMA}`);
  if ((carried || round.inputsSha256 !== undefined) && !SHA256.test(String(round.inputsSha256)))
    problems.push("inputsSha256 必须是 64 位十六进制");
  if (typeof round.suite !== "string" || !SUITE.test(round.suite))
    problems.push("suite 必须是小写字母、数字和连字符组成的题集名");
  if (typeof round.commit !== "string" || !COMMIT.test(round.commit))
    problems.push("commit 必须是完整的 40 位提交号");
  if (
    typeof round.recordedAt !== "string" ||
    Number.isNaN(Date.parse(round.recordedAt)) ||
    new Date(round.recordedAt).toISOString() !== round.recordedAt
  )
    problems.push("recordedAt 必须是 ISO 时间");
  if (voided) {
    if (!VOID_REASONS.includes(round.reason))
      problems.push(`reason 必须是 ${VOID_REASONS.join("、")} 之一`);
    for (const key of Object.keys(round))
      if (!VOID_FIELDS.includes(key)) problems.push(`没考成的一行里不认识的字段 ${key}`);
    return problems;
  }
  if (carried) {
    for (const key of Object.keys(round))
      if (!CARRIED_FIELDS.includes(key)) problems.push(`沿用旧成绩的一行里不认识的字段 ${key}`);
    return problems;
  }
  if (round.private !== undefined && round.private !== true)
    problems.push("private 只能不写或写 true");
  if (round.exam !== undefined && !Array.isArray(round.questions))
    problems.push("考试的一轮要带每道题的成绩");
  if (round.questions !== null) {
    if (!Array.isArray(round.questions)) problems.push("questions 必须是列表或 null");
    else {
      problems.push(
        ...resultProblems({
          schema: RESULT_SCHEMA,
          questions: round.questions,
          ...(round.exam === undefined ? {} : { exam: round.exam }),
        }).map((problem) => `questions：${problem}`),
      );
      if (sealed && round.private)
        for (const [index, question] of round.questions.entries())
          for (const field of NOTE_FIELDS)
            if (question?.[field] !== undefined)
              problems.push(`questions[${index}].${field} 是私有题的说明，只能放进密文`);
    }
  }
  return problems;
}

export function sealRound(round, publicKeyPem) {
  if (!round.private || !Array.isArray(round.questions)) return { round };
  const notes = {};
  const questions = round.questions.map((question) => {
    const { title, reason, ...rest } = question;
    if (title !== undefined || reason !== undefined)
      notes[question.id] = {
        ...(title !== undefined ? { title } : {}),
        ...(reason !== undefined ? { reason } : {}),
      };
    return rest;
  });
  const bare = { ...round, questions };
  if (Object.keys(notes).length === 0) return { round: bare };
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(boundTo(bare));
  const body = Buffer.concat([cipher.update(JSON.stringify(notes), "utf8"), cipher.final()]);
  return {
    round: bare,
    sealed: {
      key: publicEncrypt(
        { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
        key,
      ).toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      body: body.toString("base64"),
    },
  };
}

export function openPayload(payload, privateKeyPem) {
  const { round, sealed } = payload ?? {};
  const problems = roundProblems(round, { sealed: true });
  if (problems.length > 0) throw new Error(problems.join("；"));
  if (sealed === undefined) return round;
  if (!round.private) throw new Error("只有私有题集的成绩带密文");
  if (privateKeyPem === null) throw new Error("生产机上没有解开私有题说明的钥匙");
  let key;
  try {
    key = privateDecrypt(
      { key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(String(sealed.key), "base64"),
    );
  } catch {
    throw new Error("私有题说明解不开：钥匙不对，或者密文和这一轮对不上");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(String(sealed.iv), "base64"));
  decipher.setAAD(boundTo(round));
  decipher.setAuthTag(Buffer.from(String(sealed.tag), "base64"));
  let notes;
  try {
    notes = JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(String(sealed.body), "base64")),
        decipher.final(),
      ]).toString("utf8"),
    );
  } catch {
    throw new Error("私有题说明解不开：钥匙不对，或者密文和这一轮对不上");
  }
  const ids = new Set(round.questions.map((question) => question.id));
  for (const id of Object.keys(notes))
    if (!ids.has(id)) throw new Error(`密文里的题号 ${id} 不在这一轮里`);
  const opened = {
    ...round,
    questions: round.questions.map((question) => {
      const note = notes[question.id] ?? {};
      return {
        ...question,
        ...Object.fromEntries(
          NOTE_FIELDS.filter((field) => field in note).map((field) => [field, note[field]]),
        ),
      };
    }),
  };
  const after = roundProblems(opened);
  if (after.length > 0) throw new Error(after.join("；"));
  return opened;
}

export function encodePayload(payload) {
  return gzipSync(Buffer.from(JSON.stringify(payload), "utf8")).toString("base64");
}

function plainBytes(bytes) {
  if (bytes.length > PAYLOAD_LIMIT) throw new Error("一轮成绩太大");
  if (bytes.length < 2 || bytes.readUInt16BE(0) !== GZIP_MAGIC) return bytes;
  try {
    return gunzipSync(bytes, { maxOutputLength: PAYLOAD_LIMIT });
  } catch (error) {
    throw new Error(error.code === "ERR_BUFFER_TOO_LARGE" ? "一轮成绩太大" : "成绩解压不开");
  }
}

export function decodePayload(token) {
  const bytes = Buffer.from(token, "base64");
  return JSON.parse(plainBytes(bytes).toString("utf8"));
}

function fail(code, message) {
  console.error(`EVAL_RECORD_${code} ${message}`);
  process.exit(2);
}

function seal(argv) {
  const [file, ...rest] = argv;
  if (!file) fail("USAGE", "用法：seal <rounds.jsonl> [--last] [--public-key <pem>]");
  const last = rest.includes("--last");
  const keyIndex = rest.indexOf("--public-key");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const keyFile = keyIndex >= 0 ? rest[keyIndex + 1] : path.join(root, DEFAULT_PUBLIC_KEY);
  const rounds = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
  const chosen = last ? rounds.slice(-1) : rounds;
  if (chosen.length === 0) fail("EMPTY", `${file} 里没有成绩`);
  const publicKey = chosen.some((round) => round.private) ? readFileSync(keyFile, "utf8") : null;
  for (const round of chosen) {
    const payload = sealRound(round, publicKey);
    const problems = roundProblems(payload.round, { sealed: true });
    if (problems.length > 0) fail("INVALID", `${round.suite ?? "?"}：${problems.join("；")}`);
    console.log(encodePayload(payload));
  }
}

function open(argv) {
  const keyIndex = argv.indexOf("--key");
  const keyFile = keyIndex >= 0 ? argv[keyIndex + 1] : null;
  let privateKey = null;
  if (keyFile) {
    try {
      privateKey = readFileSync(keyFile, "utf8");
    } catch {
      privateKey = null;
    }
  }
  const input = readFileSync(0, "utf8");
  if (Buffer.byteLength(input) > PAYLOAD_LIMIT * 4) fail("TOO_LARGE", "一次送来的成绩太大");
  const tokens = input.split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) fail("EMPTY", "没有收到成绩");
  const lines = [];
  for (const [index, token] of tokens.entries()) {
    try {
      lines.push(JSON.stringify(openPayload(decodePayload(token), privateKey)));
    } catch (error) {
      fail("INVALID", `第 ${index + 1} 轮：${error.message}`);
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "seal") seal(rest);
  else if (command === "open") open(rest);
  else fail("USAGE", "用法：seal <rounds.jsonl> [--last] | open [--key <私钥>] < 成绩");
}
