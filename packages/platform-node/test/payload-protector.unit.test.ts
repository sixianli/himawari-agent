import { createHash } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type PayloadRecord, payloadPlaintextBytes } from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertProductionSecretSource,
  COMPRESSED_PAYLOAD_ALGORITHM,
  EnvelopePayloadProtector,
  HOST_SECRET_ERROR_CODES,
  InMemoryDevelopmentSecretSource,
  PAYLOAD_ALGORITHM,
  PAYLOAD_INTEGRITY_ERROR_CODES,
  RestrictedProviderSecretSource,
  RestrictedSecretFileSource,
} from "../src/index.js";

const OWNER_ID = createOwnerId("owner-payload-test");
const AGENT_ID = createAgentId("agent-payload-test");
const KEY_V1 = Uint8Array.from({ length: 32 }, (_, index) => index);
const KEY_V2 = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function request(plaintext = "Himawari payload known answer") {
  return {
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    ref: "payload-known-answer",
    dataClassification: "private" as const,
    contentType: "text/plain; charset=utf-8",
    plaintext: new TextEncoder().encode(plaintext),
    createdAt: "2026-08-26T00:00:00.000Z",
  };
}

function deterministicRandom(): (length: number) => Uint8Array {
  let call = 0;
  return (length) => {
    const offset = [0xa0, 0x10, 0x20][call++] ?? 0x30;
    return Uint8Array.from({ length }, (_, index) => (offset + index) & 0xff);
  };
}

function protector(randomBytes?: (length: number) => Uint8Array): EnvelopePayloadProtector {
  return new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({
      "payload-kek@v1": KEY_V1,
      "payload-kek@v2": KEY_V2,
    }),
    activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
    ...(randomBytes ? { randomBytes } : {}),
  });
}

describe("EnvelopePayloadProtector", () => {
  it("[ADR 0331] still opens a payload stored in the frozen uncompressed v1 envelope under the old sensitive label", async () => {
    const input = request();
    const stored: PayloadRecord = {
      ref: input.ref,
      dataClassification: "sensitive",
      contentType: input.contentType,
      ciphertext: Buffer.from("dcdf186fa926c7dbba090d68f55cddd0d33972a0989193a337e87449f5", "hex"),
      encryption: {
        algorithm: PAYLOAD_ALGORITHM,
        keyRef: "payload-kek",
        kekVersion: "v1",
        dekVersion: "dek-v1",
        nonce: "EBESExQVFhcYGRob",
        wrapNonce: "ICEiIyQlJicoKSor",
        authenticationTag: "NiRfeZAYTbHrkKMxHgetVA",
        wrappedDek: "cpsE08g9vKmy1ehlbbVaVmD4Xi8zNdVZ1E_WqfU34LY",
        wrapAuthenticationTag: "GoQirhdHT3P5mO5uuh2kfg",
        aadDigest: "sha256:3dd68cc3d29904e52294856e109ff7321598630bfb57b51ec7c96a3976f4a0a6",
        ciphertextDigest: "sha256:fcec2d59ee0ef4575367ae6bfb9a8ebeec1a604359d9cf528340fcfd31c0becc",
      },
      storage: { kind: "inline" },
      contentDigest: "sha256:2d56f588dbba88150ab90fa9b03b311e7015c3d1d955088f94c9b059c68d3863",
      createdAt: input.createdAt,
    };
    await expect(
      protector().unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload: stored }),
    ).resolves.toEqual(input.plaintext);
  });

  it("[I-261222-tysi] opens a batch with one read of the key, and reads the key again for the next batch", async () => {
    const source = new InMemoryDevelopmentSecretSource({ "payload-kek@v1": KEY_V1 });
    let reads = 0;
    let missing = false;
    const counted = new EnvelopePayloadProtector({
      keys: {
        kind: source.kind,
        productionSuitable: source.productionSuitable,
        resolve: async (ref, version) => {
          reads += 1;
          if (missing) throw new Error("fixture key removed");
          return source.resolve(ref, version);
        },
      },
      activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
    });
    const payload = await counted.protect(request());
    const open = () =>
      Promise.allSettled(
        Array.from({ length: 50 }, () =>
          counted.unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload }),
        ),
      );
    reads = 0;
    expect((await open()).every(({ status }) => status === "fulfilled")).toBe(true);
    expect(reads).toBe(1);
    missing = true;
    expect((await open()).every(({ status }) => status === "rejected")).toBe(true);
    expect(reads).toBe(2);
  });

  it("compresses before encrypting, so repeated text is stored small and still opens", async () => {
    const text = JSON.stringify(
      Array.from({ length: 400 }, (_, index) => ({
        role: "toolResult",
        content: `东京明天晴，最高 12 度。Tokyo weather result ${index % 7}`,
      })),
    );
    const input = request(text);
    const protectedPayload = await protector(deterministicRandom()).protect(input);
    expect(protectedPayload.encryption.algorithm).toBe(COMPRESSED_PAYLOAD_ALGORITHM);
    expect(protectedPayload.ciphertext.byteLength).toBeLessThan(input.plaintext.byteLength / 5);
    expect(protectedPayload.contentDigest).toBe(
      `sha256:${createHash("sha256").update(input.plaintext).digest("hex")}`,
    );
    await expect(
      protector().unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload: protectedPayload }),
    ).resolves.toEqual(input.plaintext);
    await expect(
      protector().unprotect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        payload: {
          ...protectedPayload,
          encryption: { ...protectedPayload.encryption, algorithm: PAYLOAD_ALGORITHM },
        },
      }),
    ).rejects.toMatchObject({ code: PAYLOAD_INTEGRITY_ERROR_CODES.AUTHENTICATION_FAILED });
  });

  it("states the plaintext size so size limits can be checked before decrypting", async () => {
    const input = request("x".repeat(5000));
    const payload = await protector().protect(input);
    expect(payload.ciphertext.byteLength).toBeLessThan(1000);
    expect(payload.encryption.plaintextBytes).toBe(5000);
    expect(payloadPlaintextBytes(payload)).toBe(5000);
  });

  it("refuses a compressed payload whose envelope understates or omits its plaintext size", async () => {
    const payload = await protector().protect(request("x".repeat(5000)));
    const open = (encryption: PayloadRecord["encryption"]) =>
      protector().unprotect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        payload: { ...payload, encryption },
      });
    await expect(open({ ...payload.encryption, plaintextBytes: 100 })).rejects.toMatchObject({
      code: PAYLOAD_INTEGRITY_ERROR_CODES.DIGEST_MISMATCH,
    });
    await expect(open({ ...payload.encryption, plaintextBytes: 6000 })).rejects.toMatchObject({
      code: PAYLOAD_INTEGRITY_ERROR_CODES.DIGEST_MISMATCH,
    });
    const { plaintextBytes: _omitted, ...withoutSize } = payload.encryption;
    await expect(open(withoutSize)).rejects.toMatchObject({
      code: PAYLOAD_INTEGRITY_ERROR_CODES.INVALID_ENVELOPE,
    });
  });

  it("uses unique nonces and round-trips arbitrary payloads", async () => {
    const instance = protector();
    const nonces = new Set<string>();
    for (let index = 0; index < 64; index += 1) {
      const input = request(`payload-${index}-${"x".repeat(index)}`);
      const payload = await instance.protect({ ...input, ref: `payload-property-${index}` });
      expect(nonces.has(payload.encryption.nonce ?? "")).toBe(false);
      nonces.add(payload.encryption.nonce ?? "");
      await expect(
        instance.unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload }),
      ).resolves.toEqual(input.plaintext);
    }
  });

  it("rejects ciphertext, tag, digest, and AAD tampering", async () => {
    const instance = protector();
    const payload = await instance.protect(request());
    const changedCiphertext = new Uint8Array(payload.ciphertext);
    changedCiphertext[0] = (changedCiphertext[0] ?? 0) ^ 0xff;

    await expect(
      instance.unprotect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        payload: { ...payload, ciphertext: changedCiphertext },
      }),
    ).rejects.toMatchObject({ code: PAYLOAD_INTEGRITY_ERROR_CODES.DIGEST_MISMATCH });
    await expect(
      instance.unprotect({
        ownerId: createOwnerId("owner-wrong"),
        agentId: AGENT_ID,
        payload,
      }),
    ).rejects.toMatchObject({ code: PAYLOAD_INTEGRITY_ERROR_CODES.AUTHENTICATION_FAILED });
    await expect(
      instance.unprotect({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        payload: { ...payload, contentDigest: "sha256:bad" },
      }),
    ).rejects.toMatchObject({ code: PAYLOAD_INTEGRITY_ERROR_CODES.DIGEST_MISMATCH });
  });

  it("rewraps the DEK for a new KEK without changing ciphertext", async () => {
    const instance = protector();
    const payload = await instance.protect(request());
    const rotated = await instance.rewrap({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      payload,
      targetKeyRef: "payload-kek",
      targetKekVersion: "v2",
    });

    expect(rotated.ciphertext).toEqual(payload.ciphertext);
    expect(rotated.encryption).toMatchObject({ kekVersion: "v2", dekVersion: "dek-v1" });
    expect(rotated.encryption.wrappedDek).not.toBe(payload.encryption.wrappedDek);
    await expect(
      instance.unprotect({ ownerId: OWNER_ID, agentId: AGENT_ID, payload: rotated }),
    ).resolves.toEqual(request().plaintext);
    await expect(
      instance.rewrap({
        ownerId: createOwnerId("owner-wrong"),
        agentId: AGENT_ID,
        payload,
        targetKeyRef: "payload-kek",
        targetKekVersion: "v2",
      }),
    ).rejects.toMatchObject({ code: PAYLOAD_INTEGRITY_ERROR_CODES.AUTHENTICATION_FAILED });
  });
});

describe("host secret sources", () => {
  it("loads only absolute, permission-restricted secret files", async () => {
    const root = path.join(tmpdir(), `himawari-secret-${crypto.randomUUID()}`);
    temporaryRoots.push(root);
    await mkdir(root, { mode: 0o700 });
    await writeFile(path.join(root, "payload-kek.v1"), Buffer.from(KEY_V1).toString("base64"), {
      mode: 0o600,
    });
    const source = new RestrictedSecretFileSource(root);
    assertProductionSecretSource(source);
    await expect(source.resolve("payload-kek", "v1")).resolves.toEqual(KEY_V1);

    await chmod(path.join(root, "payload-kek.v1"), 0o644);
    await expect(source.resolve("payload-kek", "v1")).rejects.toMatchObject({
      code: HOST_SECRET_ERROR_CODES.SOURCE_UNSAFE,
    });
  });

  it("loads opaque provider credentials without applying encryption-key decoding", async () => {
    const root = path.join(tmpdir(), `himawari-provider-secret-${crypto.randomUUID()}`);
    temporaryRoots.push(root);
    await mkdir(root, { mode: 0o700 });
    await writeFile(path.join(root, "openrouter-api-key.v1"), "opaque-provider-token-123456\n", {
      mode: 0o600,
    });
    const source = new RestrictedProviderSecretSource(root);
    assertProductionSecretSource(source);
    await expect(source.resolve("openrouter-api-key", "v1")).resolves.toBe(
      "opaque-provider-token-123456",
    );

    await chmod(path.join(root, "openrouter-api-key.v1"), 0o644);
    await expect(source.resolve("openrouter-api-key", "v1")).rejects.toMatchObject({
      code: HOST_SECRET_ERROR_CODES.SOURCE_UNSAFE,
    });
  });

  it("rejects in-memory and environment source kinds for production", () => {
    expect(() =>
      assertProductionSecretSource(
        new InMemoryDevelopmentSecretSource({ "payload-kek@v1": KEY_V1 }),
      ),
    ).toThrowError(expect.objectContaining({ code: HOST_SECRET_ERROR_CODES.SOURCE_UNSAFE }));
  });
});
