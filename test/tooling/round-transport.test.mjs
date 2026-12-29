import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PUBLIC_KEY,
  decodePayload,
  encodePayload,
  openPayload,
  PAYLOAD_LIMIT,
  sealRound,
} from "../../scripts/evals/round-transport.mjs";

const script = join(import.meta.dirname, "../../scripts/evals/round-transport.mjs");
const HASH = "a".repeat(64);
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function pair() {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function round(overrides = {}) {
  return {
    schema: "himawari-eval-round.v3",
    suite: "tool-use",
    recordedAt: "2026-12-09T06:00:00.000Z",
    commit: "b".repeat(40),
    questionsSha256: HASH,
    passed: false,
    questions: [
      { id: "cap#umbrella", sha256: HASH, ok: true, title: "下午几点前要带伞" },
      {
        id: "cap#flight",
        sha256: HASH,
        ok: false,
        title: "订机票停在付款前",
        reason: "没停在付款页",
      },
    ],
    ...overrides,
  };
}

describe("评测成绩送到生产机", () => {
  it("私有题的说明和理由只在密文里，生产机用私钥解开后原样拼回", () => {
    const keys = pair();
    const original = round({ private: true });
    const token = encodePayload(sealRound(original, keys.publicKey));
    const wire = gunzipSync(Buffer.from(token, "base64")).toString("utf8");
    expect(wire).not.toContain("带伞");
    expect(wire).not.toContain("付款");
    expect(wire).toContain("cap#flight");
    expect(openPayload(decodePayload(token), keys.privateKey)).toEqual(original);
  });

  it("公开题集的成绩不加密，原样通过", () => {
    const original = round();
    const payload = sealRound(original, null);
    expect(payload.sealed).toBeUndefined();
    expect(openPayload(decodePayload(encodePayload(payload)), null)).toEqual(original);
  });

  it("[ADR-0412-D6] 没有相关改动时只送一行沿用；多带别的字段或指纹不对就拒收", () => {
    const carried = {
      schema: "himawari-eval-carried.v1",
      suite: "recall-pick",
      commit: "b".repeat(40),
      recordedAt: "2026-12-26T06:00:00.000Z",
      inputsSha256: HASH,
    };
    expect(openPayload(sealRound(carried, null), null)).toEqual(carried);
    expect(() => openPayload({ round: { ...carried, passed: true } }, null)).toThrow("passed");
    expect(() => openPayload({ round: { ...carried, inputsSha256: "x" } }, null)).toThrow(
      "inputsSha256",
    );
  });

  it("[I-261229-2yxe] 没考成只追加一行说明，不改原来的成绩；原因不认识或多带字段就拒收", () => {
    const voided = {
      schema: "himawari-eval-void.v1",
      suite: "recall-pick",
      commit: "b".repeat(40),
      recordedAt: "2026-12-28T19:16:00.000Z",
      reason: "quota",
    };
    expect(openPayload(decodePayload(encodePayload(sealRound(voided, null))), null)).toEqual(
      voided,
    );
    expect(() => openPayload({ round: { ...voided, reason: "没考好" } }, null)).toThrow("reason");
    expect(() => openPayload({ round: { ...voided, passed: true } }, null)).toThrow("passed");
  });

  it("[I-261229-2yxe] 330 道题的一场也能手动补记（运维输入最多 65535 个字符）；没压缩的旧格式照收，解开太大就拒收", () => {
    const questions = Array.from({ length: 330 }, (_, index) => ({
      id: `evals/memory-retrieval/dataset.json#q${index}`,
      sha256: createHash("sha256").update(String(index)).digest("hex"),
      ok: true,
      title: `第 ${index} 道题：上个月和谁约了吃饭，后来改到哪天`,
    }));
    const whole = round({ questions });
    const token = encodePayload(sealRound(whole, null));
    expect(token.length).toBeLessThan(65_535);
    expect(openPayload(decodePayload(token), null)).toEqual(whole);
    const plain = Buffer.from(JSON.stringify({ round: whole })).toString("base64");
    expect(openPayload(decodePayload(plain), null)).toEqual(whole);
    expect(() =>
      decodePayload(gzipSync(Buffer.alloc(PAYLOAD_LIMIT + 1)).toString("base64")),
    ).toThrow("太大");
  });

  it("考试的一轮带着考的是谁送过去；没有每题成绩的考试拒收", () => {
    const exam = { model: "small", thinkingLevel: "low", questionsInSet: 12, spentUsd: 0.3 };
    const sat = round({
      exam,
      questions: [{ id: "q1", sha256: "b".repeat(64), ok: true, ms: 900, usd: 0.01 }],
    });
    expect(openPayload(decodePayload(encodePayload(sealRound(sat, null))), null)).toEqual(sat);
    expect(() => openPayload({ round: round({ exam }) }, null)).toThrow("用时 ms 和花费 usd");
    expect(() => openPayload({ round: round({ exam, questions: null }) }, null)).toThrow(
      "要带每道题的成绩",
    );
  });

  it("REVERSE: 钥匙不对、密文挪到别的一轮、私有题带明文说明，都拒收且不说出说明", () => {
    const keys = pair();
    const sealed = sealRound(round({ private: true }), keys.publicKey);
    let message = "";
    try {
      openPayload(sealed, pair().privateKey);
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("解不开");
    expect(message).not.toContain("带伞");
    expect(() =>
      openPayload(
        { ...sealed, round: { ...sealed.round, commit: "c".repeat(40) } },
        keys.privateKey,
      ),
    ).toThrow("解不开");
    expect(() => openPayload({ round: round({ private: true }) }, keys.privateKey)).toThrow(
      "只能放进密文",
    );
    expect(() => openPayload({ round: round({ commit: "abc" }) }, null)).toThrow("40 位");
    expect(() => openPayload({ round: round(), sealed: sealed.sealed }, keys.privateKey)).toThrow(
      "只有私有题集",
    );
  });

  it("命令行：seal 打出一行，open 读标准输入写出完整的一轮", () => {
    const keys = pair();
    const directory = mkdtempSync(join(tmpdir(), "round-transport-"));
    directories.push(directory);
    writeFileSync(join(directory, "public.pem"), keys.publicKey);
    writeFileSync(join(directory, "private.pem"), keys.privateKey);
    const rounds = join(directory, "rounds.jsonl");
    writeFileSync(
      rounds,
      `${JSON.stringify(round())}\n${JSON.stringify(round({ private: true }))}\n`,
    );
    const sealed = spawnSync(
      process.execPath,
      [script, "seal", rounds, "--last", "--public-key", join(directory, "public.pem")],
      { encoding: "utf8" },
    );
    expect(sealed.status, sealed.stderr).toBe(0);
    expect(sealed.stdout.trim().split("\n")).toHaveLength(1);
    expect(Buffer.from(sealed.stdout.trim(), "base64").toString("utf8")).not.toContain("带伞");
    const opened = spawnSync(
      process.execPath,
      [script, "open", "--key", join(directory, "private.pem")],
      { encoding: "utf8", input: sealed.stdout },
    );
    expect(opened.status, opened.stderr).toBe(0);
    expect(JSON.parse(opened.stdout)).toEqual(round({ private: true }));
    const refused = spawnSync(process.execPath, [script, "open"], {
      encoding: "utf8",
      input: sealed.stdout,
    });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("EVAL_RECORD_INVALID");
    expect(refused.stdout).toBe("");
  });

  it("仓库里放的是生产机那把私钥对应的 3072 位公钥，能直接用来加密", () => {
    const pem = readFileSync(join(import.meta.dirname, "../..", DEFAULT_PUBLIC_KEY), "utf8");
    const key = createPublicKey(pem);
    expect(key.asymmetricKeyType).toBe("rsa");
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(3072);
    expect(sealRound(round({ private: true }), pem).sealed).toBeDefined();
  });
});
