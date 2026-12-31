import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type VaultCryptoPort,
  type VaultNotifierPort,
  type VaultReleaseOutcome,
  VaultService,
  type VaultStorePort,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { NodeVaultCrypto } from "@himawari-agent/platform-node";
import { VaultTestPhone } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

const bankPw = `pw-${randomBytes(6).toString("hex")}`;
const OWNER_ID = createOwnerId("owner-vault");
const AGENT_ID = createAgentId("agent-vault");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const BANK = "https://bank.example.com";
const SHOP = "https://shop.example.com";
const DEVICE = "device-vault-phone-0001";

function override<T extends object>(real: T, replacements: Partial<T>): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (Object.hasOwn(replacements, property)) return replacements[property as keyof T];
      const value = Reflect.get(real, property, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
  });
}

function flipCharacter(value: string): string {
  const index = 10;
  const replacement = value[index] === "A" ? "B" : "A";
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
}

describe("[vault-approval] one approval releases exactly the requested items once", () => {
  const directories: string[] = [];
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function setup(
    wrap: {
      crypto?: (real: VaultCryptoPort) => VaultCryptoPort;
      store?: (real: VaultStorePort) => VaultStorePort;
    } = {},
  ) {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-vault-"));
    directories.push(stateRoot);
    const database = await openMigratedDatabase(path.join(stateRoot, "product.sqlite"));
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    let clock = Date.parse("2026-11-25T01:00:00.000Z");
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => new Date(clock).toISOString(),
    });
    closers.push(() => repository.close());
    const timers: (() => void)[] = [];
    const notified: string[] = [];
    const notifier: VaultNotifierPort = {
      approvalNeeded: async (input) => {
        notified.push(input.requestId);
      },
      codeNeeded: async () => undefined,
    };
    const service = new VaultService({
      store: wrap.store ? wrap.store(repository.vault()) : repository.vault(),
      crypto: wrap.crypto ? wrap.crypto(new NodeVaultCrypto()) : new NodeVaultCrypto(),
      notifier,
      now: () => new Date(clock),
      setTimer: (callback) => {
        timers.push(callback);
        return { cancel: () => undefined };
      },
    });
    const phone = new VaultTestPhone();
    const advance = (milliseconds: number) => {
      clock += milliseconds;
    };
    return { service, phone, repository, notified, timers, advance, stateRoot };
  }

  async function withItem(
    context: Awaited<ReturnType<typeof setup>>,
    values: Record<string, string> = { username: "andy", password: bankPw },
  ) {
    const added = context.phone.add({
      name: "招商银行网银",
      kind: "login",
      origins: [BANK],
      values,
    });
    await context.service.applyDeviceChange(scope, added.change);
    return added.id;
  }

  async function pending(
    context: Awaited<ReturnType<typeof setup>>,
    itemIds: readonly string[],
    origin = BANK,
  ) {
    const outcome = context.service.requestRelease({
      ...scope,
      runId: "run-1",
      itemIds,
      origin,
      pageVersion: "page-1",
      purpose: "登录查余额",
      background: false,
    });
    const before = context.notified.length;
    await vi.waitFor(() => expect(context.notified.length).toBe(before + 1), { timeout: 10_000 });
    const snapshot = await context.service.snapshot(scope);
    const request = snapshot.pending.find((entry) => entry.id === context.notified.at(-1));
    if (!request) throw new Error("no pending request");
    return { outcome, request };
  }

  it("keeps file passwords apart from website ones, both ways", async () => {
    const context = await setup();
    const { phone, service } = context;
    const file = phone.add({
      name: "工资单.pdf",
      kind: "file",
      origins: [],
      values: { password: bankPw },
    });
    await service.applyDeviceChange(scope, file.change);
    const login = await withItem(context);
    expect((await service.listForModel(scope)).map(({ id }) => id)).toEqual([login]);
    await expect(
      service.requestRelease({
        ...scope,
        runId: null,
        itemIds: [file.id],
        origin: BANK,
        pageVersion: null,
        purpose: "登录",
        background: false,
      }),
    ).rejects.toMatchObject({ code: "VAULT_ORIGIN_NOT_ALLOWED" });
    const release = await service.requestFileRelease({
      ...scope,
      approvalId: "approval:1",
      fileName: "工资单.pdf",
    });
    const [request] = (await service.snapshot(scope)).pending;
    expect(request).toMatchObject({ id: release?.requestId, itemIds: [file.id] });
    for (const wrong of [
      { origins: [BANK] },
      { backgroundAllowed: true },
      { kind: "login" as const },
    ]) {
      const other = new VaultTestPhone().add({
        name: "x",
        kind: "file",
        origins: [],
        values: { password: bankPw },
        ...wrong,
      });
      await expect(async () =>
        service.applyDeviceChange(scope, other.change),
      ).rejects.toMatchObject({
        code: "VAULT_INPUT_INVALID",
      });
    }
  });

  it("asks for at most eight file passwords, the ones that opened something last first", async () => {
    const context = await setup();
    const { phone, service, advance } = context;
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const { id, change } = phone.add({
        name: `${index}.pdf`,
        kind: "file",
        origins: [],
        values: { password: `${bankPw}${index}` },
      });
      await service.applyDeviceChange(scope, change);
      ids.push(id);
      advance(1_000);
    }
    const ask = async (approvalId: string) => {
      const release = await service.requestFileRelease({ ...scope, approvalId, fileName: "a.pdf" });
      const request = (await service.snapshot(scope)).pending.find(
        ({ id }) => id === release?.requestId,
      );
      if (!release || !request) throw new Error("NOT_ASKED");
      return { release, request };
    };
    const first = await ask("approval:1");
    expect(first.request.itemIds).toEqual(ids.slice(2).reverse());
    await service.approve(
      scope,
      { deviceId: DEVICE, confirmed: true },
      await phone.approval({ request: first.request, deviceId: DEVICE }),
    );
    const outcome = await first.release.outcome;
    if (outcome.kind !== "approved") throw new Error(outcome.kind);
    await service.recordFileOpening(scope, outcome.secrets, ids[3] as string);
    outcome.secrets.wipe();
    advance(1_000);
    expect((await ask("approval:2")).request.itemIds.slice(0, 2)).toEqual([ids[3], ids[9]]);
    expect(context.notified).toEqual([]);
  });

  it("releases the values once after a confirmed approval and never twice", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    expect(context.notified).toEqual([request.id]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body);
    const result = (await outcome) as Extract<VaultReleaseOutcome, { kind: "approved" }>;
    expect(result.kind).toBe("approved");
    expect(result.secrets.items[0]?.fields.get("password")?.toString("utf8")).toBe(bankPw);
    expect(result.secrets.items[0]?.fields.get("username")?.toString("utf8")).toBe("andy");
    result.secrets.wipe();
    expect(result.secrets.items[0]?.fields.get("password")?.every((byte) => byte === 0)).toBe(true);
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_CLOSED" });
  });

  async function pendingNewLogin(
    context: Awaited<ReturnType<typeof setup>>,
    changes: Partial<Parameters<VaultService["requestNewLogin"]>[0]> = {},
  ) {
    const before = context.notified.length;
    const outcome = context.service.requestNewLogin({
      ...scope,
      runId: "run-1",
      name: "shop.example.com",
      username: "k3v9q2@siyi.win",
      origin: SHOP,
      pageVersion: "page-1",
      purpose: "注册 shop.example.com",
      maximumLength: 16,
      ...changes,
    });
    await vi.waitFor(() => expect(context.notified.length).toBe(before + 1), { timeout: 10_000 });
    const { pending: listed } = await context.service.snapshot(scope);
    const request = listed.find((entry) => entry.id === context.notified.at(-1));
    if (!request) throw new Error("no pending request");
    return { outcome, request };
  }

  it("lets the phone make and keep a new password, then releases it for that page only", async () => {
    const context = await setup();
    const { outcome, request } = await pendingNewLogin(context);
    expect(request).toMatchObject({
      itemVersions: [1],
      origin: SHOP,
      newLogin: { name: "shop.example.com", username: "k3v9q2@siyi.win", maximumLength: 16 },
    });
    const change = context.phone.createFor(request, bankPw);
    const body = { ...(await context.phone.approval({ request, deviceId: DEVICE })), change };
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: false }, body),
    ).rejects.toMatchObject({ code: "VAULT_CONFIRMATION_REQUIRED" });
    expect(await context.service.listForModel(scope)).toEqual([]);
    await context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body);
    const result = (await outcome) as Extract<VaultReleaseOutcome, { kind: "approved" }>;
    expect(result.secrets.items[0]?.fields.get("password")?.toString("utf8")).toBe(bankPw);
    expect(await context.service.listForModel(scope)).toEqual([
      { id: request.itemIds[0], name: "shop.example.com", kind: "login", sites: [SHOP] },
    ]);
  });

  it("releases the password it already made when the same registration asks again", async () => {
    const context = await setup();
    const first = await pendingNewLogin(context);
    await context.service.applyDeviceChange(scope, context.phone.createFor(first.request, bankPw));
    await context.service.deny(scope, { requestId: first.request.id, nonce: first.request.nonce });
    const again = await pendingNewLogin(context);
    expect(again.request).toMatchObject({ itemIds: first.request.itemIds, newLogin: null });
    const other = await pendingNewLogin(context, { username: "other@siyi.win" });
    expect(other.request.itemIds).not.toEqual(first.request.itemIds);
    expect(other.request.newLogin).toMatchObject({ username: "other@siyi.win" });
  });

  it("refuses a release that does not bring the new password to keep", async () => {
    const context = await setup();
    const { outcome, request } = await pendingNewLogin(context);
    context.phone.createFor(request, bankPw);
    await expect(
      context.service.approve(
        scope,
        { deviceId: DEVICE, confirmed: true },
        await context.phone.approval({ request, deviceId: DEVICE }),
      ),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_MISMATCH" });
    expect((await outcome).kind).toBe("denied");
  });

  it("refuses a new password kept under another address than the one being registered", async () => {
    const context = await setup();
    const { outcome, request } = await pendingNewLogin(context);
    const change = context.phone.createFor(
      {
        ...request,
        newLogin: { name: "shop.example.com", username: "andy@gmail.com", maximumLength: null },
      },
      bankPw,
    );
    const body = { ...(await context.phone.approval({ request, deviceId: DEVICE })), change };
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_MISMATCH" });
    expect((await outcome).kind).toBe("denied");
  });

  it("keeps nothing but the one new login an approval is about", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { request } = await pendingNewLogin(context);
    const change = context.phone.createFor(request, bankPw);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    const confirmed = { deviceId: DEVICE, confirmed: true };
    for (const altered of [
      { ...change, deletes: [itemId] },
      { ...change, rotation: true },
      { ...change, upserts: [] },
      { ...change, upserts: [{ ...change.upserts[0], id: itemId, version: 2 }] },
      { ...change, upserts: [{ ...change.upserts[0], origins: [SHOP, BANK] }] },
      { ...change, upserts: [{ ...change.upserts[0], backgroundAllowed: true }] },
    ])
      await expect(
        context.service.approve(scope, confirmed, { ...body, change: altered }),
      ).rejects.toMatchObject({ code: "VAULT_REQUEST_MISMATCH" });
    expect((await context.service.listForModel(scope)).map(({ id }) => id)).toEqual([itemId]);
    await context.service.approve(scope, confirmed, { ...body, change });
    expect(await context.service.listForModel(scope)).toHaveLength(2);
  });

  it("does not let an ordinary approval change the vault", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    const { change } = context.phone.add({
      name: "论坛",
      kind: "login",
      origins: [BANK],
      values: { password: "forum-pw" },
    });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, { ...body, change }),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_MISMATCH" });
    expect(await context.service.listForModel(scope)).toHaveLength(1);
  });

  it.each([
    ["an empty name", { name: "" }],
    ["a hidden character in the address", { username: "a\u202eb@siyi.win" }],
    ["an empty address", { username: "" }],
    ["a page that is not https", { origin: "http://shop.example.com" }],
    ["a length no password fits in", { maximumLength: 0 }],
  ])("does not ask the phone for a new login with %s", async (_name, changes) => {
    const context = await setup();
    await expect(
      context.service.requestNewLogin({
        ...scope,
        runId: null,
        name: "shop.example.com",
        username: "k3v9q2@siyi.win",
        origin: SHOP,
        pageVersion: null,
        purpose: "注册",
        maximumLength: null,
        ...changes,
      }),
    ).rejects.toMatchObject({ code: "VAULT_INPUT_INVALID" });
    expect(context.notified).toEqual([]);
  });

  it("refuses an approval without the Face ID confirmation signature", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: false }, body),
    ).rejects.toMatchObject({ code: "VAULT_CONFIRMATION_REQUIRED" });
  });

  it.each([
    ["nonce", (body: Record<string, unknown>) => ({ ...body, nonce: "A".repeat(43) })],
    [
      "origin",
      (body: Record<string, unknown>) => ({ ...body, origin: "https://evil.example.com" }),
    ],
    ["page version", (body: Record<string, unknown>) => ({ ...body, pageVersion: "page-2" })],
    [
      "ephemeral key",
      (body: Record<string, unknown>) => ({
        ...body,
        ephemeralPublicKey: flipCharacter(String(body["ephemeralPublicKey"])),
      }),
    ],
    [
      "expiry",
      (body: Record<string, unknown>) => ({ ...body, expiresAt: "2099-01-01T00:00:00.000Z" }),
    ],
    [
      "item list",
      (body: Record<string, unknown>) => ({ ...body, itemIds: ["vi_AAAAAAAAAAAAAAAAAAAAAA"] }),
    ],
    ["item version", (body: Record<string, unknown>) => ({ ...body, itemVersions: [2] })],
    [
      "device",
      (body: Record<string, unknown>) => ({ ...body, deviceId: "device-other-000000001" }),
    ],
  ])("refuses an approval whose %s differs from the request", async (_name, mutate) => {
    const context = await setup();
    const itemId = await withItem(context);
    const { request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, mutate(body)),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_MISMATCH" });
  });

  it("refuses an approval after the request expired", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    context.advance(121_000);
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_CLOSED" });
    for (const fire of context.timers) fire();
    expect((await outcome).kind).toBe("expired");
  });

  it("refuses to ask for an item on a website it is not allowed on", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    await expect(
      context.service.requestRelease({
        ...scope,
        runId: null,
        itemIds: [itemId],
        origin: "https://bank.example.com.evil.test",
        pageVersion: null,
        purpose: "",
        background: false,
      }),
    ).rejects.toMatchObject({ code: "VAULT_ORIGIN_NOT_ALLOWED" });
    await expect(
      context.service.requestRelease({
        ...scope,
        runId: null,
        itemIds: [itemId],
        origin: BANK,
        pageVersion: null,
        purpose: "",
        background: true,
      }),
    ).rejects.toMatchObject({ code: "VAULT_BACKGROUND_NOT_ALLOWED" });
  });

  it("detects a ciphertext the server swapped from another item", async () => {
    const context = await setup();
    const bank = await withItem(context);
    const other = context.phone.add({
      name: "论坛",
      kind: "login",
      origins: [BANK],
      values: { password: "forum-pw" },
    });
    await context.service.applyDeviceChange(scope, other.change);
    const database = openQualifiedDatabase(path.join(context.stateRoot, "product.sqlite"));
    const bankRow = database
      .prepare("SELECT ciphertexts FROM vault_items WHERE id = ?")
      .get(bank) as { ciphertexts: string };
    database
      .prepare("UPDATE vault_items SET ciphertexts = ? WHERE id = ?")
      .run(bankRow.ciphertexts, other.id);
    database.close();
    const { outcome, request } = await pending(context, [other.id]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_RELEASE_UNREADABLE" });
    expect((await outcome).kind).toBe("denied");
  });

  it("refuses a rolled back or replayed item list", async () => {
    const context = await setup();
    const first = context.phone.add({
      name: "A",
      kind: "api_key",
      origins: ["https://api.example.com"],
      values: { api_key: "k1" },
    });
    await context.service.applyDeviceChange(scope, first.change);
    await expect(context.service.applyDeviceChange(scope, first.change)).rejects.toMatchObject({
      code: "VAULT_MANIFEST_CONFLICT",
    });
    const stale = {
      ...first.change,
      expectedManifestVersion: 1,
      manifest: { ...first.change.manifest, version: 2 },
    };
    await expect(context.service.applyDeviceChange(scope, stale)).rejects.toMatchObject({
      code: "VAULT_VERSION_NOT_NEWER",
    });
  });

  it("a denial closes the request and records it", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    await context.service.deny(scope, { requestId: request.id, nonce: request.nonce });
    expect((await outcome).kind).toBe("denied");
    expect(
      (await context.service.usage(scope, itemId)).map((entry) => [entry.outcome, entry.purpose]),
    ).toEqual([["denied", "登录查余额"]]);
  });

  it("hands over two-step codes the phone computed without the seed", async () => {
    const context = await setup();
    const itemId = await withItem(context, { password: "pw", totp: "JBSWY3DPEHPK3PXP" });
    const { outcome, request } = await pending(context, [itemId]);
    await context.service.approve(
      scope,
      { deviceId: DEVICE, confirmed: true },
      await context.phone.approval({ request, deviceId: DEVICE }),
    );
    const result = (await outcome) as Extract<VaultReleaseOutcome, { kind: "approved" }>;
    expect(result.secrets.items[0]?.fields.has("totp")).toBe(false);
    expect(result.secrets.items[0]?.totp).toHaveLength(4);
    result.secrets.wipe();
  });

  it("wipes the fields it already decrypted when a later field fails to decrypt", async () => {
    const decrypted: Uint8Array[] = [];
    const context = await setup({
      crypto: (real) =>
        override<VaultCryptoPort>(real, {
          decryptField(itemKey: Uint8Array, ciphertext: string, aad: Uint8Array) {
            if (decrypted.length === 1) throw new Error("second field unreadable");
            const plain = real.decryptField(itemKey, ciphertext, aad);
            decrypted.push(plain);
            return plain;
          },
        }),
    });
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_RELEASE_UNREADABLE" });
    expect((await outcome).kind).toBe("denied");
    expect(decrypted).toHaveLength(1);
    expect(decrypted[0]?.every((byte) => byte === 0)).toBe(true);
  });

  it("wipes the released values and records a failed use when writing the approval fails", async () => {
    const decrypted: Uint8Array[] = [];
    const context = await setup({
      crypto: (real) =>
        override<VaultCryptoPort>(real, {
          decryptField(itemKey: Uint8Array, ciphertext: string, aad: Uint8Array) {
            const plain = real.decryptField(itemKey, ciphertext, aad);
            decrypted.push(plain);
            return plain;
          },
        }),
      store: (real) =>
        override<VaultStorePort>(real, {
          async decideRequest(input: Parameters<VaultStorePort["decideRequest"]>[0]) {
            if (input.status === "approved") throw new Error("request table unavailable");
            return real.decideRequest(input);
          },
        }),
    });
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toThrow("request table unavailable");
    expect((await outcome).kind).toBe("denied");
    expect(decrypted).toHaveLength(2);
    expect(decrypted.every((plain) => plain.every((byte) => byte === 0))).toBe(true);
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "failed",
    ]);
  });

  it("tells the phone when even the failed use cannot be written, and records it once the store is back", async () => {
    let broken = true;
    const context = await setup({
      store: (real) =>
        override<VaultStorePort>(real, {
          async decideRequest(input: Parameters<VaultStorePort["decideRequest"]>[0]) {
            if (broken) throw new Error("disk full");
            return real.decideRequest(input);
          },
        }),
    });
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    await expect(
      context.service.approve(
        scope,
        { deviceId: DEVICE, confirmed: true },
        await context.phone.approval({ request, deviceId: DEVICE }),
      ),
    ).rejects.toThrow("disk full");
    expect((await outcome).kind).toBe("denied");
    broken = false;
    context.advance(121_000);
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "expired",
    ]);
  });

  it("keeps an approval whose decision is being written when the request timer fires", async () => {
    const fire: { timers: (() => void)[] } = { timers: [] };
    const context = await setup({
      store: (real) =>
        override<VaultStorePort>(real, {
          async decideRequest(input: Parameters<VaultStorePort["decideRequest"]>[0]) {
            if (input.status === "approved") {
              for (const timer of fire.timers) timer();
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            return real.decideRequest(input);
          },
        }),
    });
    fire.timers = context.timers;
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    await context.service.approve(
      scope,
      { deviceId: DEVICE, confirmed: true },
      await context.phone.approval({ request, deviceId: DEVICE }),
    );
    const result = await outcome;
    expect(result.kind).toBe("approved");
    if (result.kind === "approved") result.secrets.wipe();
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "approved",
    ]);
  });

  it("closes the request when the expiry cannot be written, and records it once the store is back", async () => {
    let broken = false;
    const context = await setup({
      store: (real) =>
        override<VaultStorePort>(real, {
          async decideRequest(input: Parameters<VaultStorePort["decideRequest"]>[0]) {
            if (broken) throw new Error("database locked");
            return real.decideRequest(input);
          },
        }),
    });
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    const body = await context.phone.approval({ request, deviceId: DEVICE });
    broken = true;
    for (const fire of context.timers) fire();
    expect((await outcome).kind).toBe("expired");
    broken = false;
    await expect(
      context.service.approve(scope, { deviceId: DEVICE, confirmed: true }, body),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_CLOSED" });
    context.advance(121_000);
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "expired",
    ]);
  });

  it("still lists the vault and its use when recording overdue requests fails", async () => {
    let broken = false;
    const context = await setup({
      store: (real) =>
        override<VaultStorePort>(real, {
          async decideRequest(input: Parameters<VaultStorePort["decideRequest"]>[0]) {
            if (broken) throw new Error("disk full");
            return real.decideRequest(input);
          },
          async expireOverdue(input: Parameters<VaultStorePort["expireOverdue"]>[0]) {
            if (broken) throw new Error("disk full");
            return real.expireOverdue(input);
          },
        }),
    });
    const itemId = await withItem(context);
    const { outcome } = await pending(context, [itemId]);
    broken = true;
    for (const fire of context.timers) fire();
    expect((await outcome).kind).toBe("expired");
    context.advance(121_000);
    const snapshot = await context.service.snapshot(scope);
    expect(snapshot.items.map((item) => item.id)).toEqual([itemId]);
    expect(snapshot.pending).toEqual([]);
    expect(await context.service.usage(scope, itemId)).toEqual([]);
    broken = false;
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "expired",
    ]);
  });

  it("closes what the owner was asked when a new version takes over, and says to ask again", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { outcome, request } = await pending(context, [itemId]);
    const code = context.service.requestCode({ ...scope, origin: BANK, purpose: "登录" });
    const [codeRequest] = context.service.pendingCodes(scope);
    if (!codeRequest) throw new Error("no code request");
    await context.service.handOver();
    expect(await outcome).toEqual({ kind: "ask_again" });
    expect(await code).toEqual({ kind: "ask_again" });
    await expect(
      context.service.approve(
        scope,
        { deviceId: DEVICE, confirmed: true },
        await context.phone.approval({ request, deviceId: DEVICE }),
      ),
    ).rejects.toMatchObject({ code: "VAULT_REQUEST_CLOSED" });
    expect(() =>
      context.service.answerCode(scope, { requestId: codeRequest.id, code: "123456" }),
    ).toThrow("VAULT_REQUEST_CLOSED");
    expect((await context.service.snapshot(scope)).pending).toEqual([]);
    const asked = context.notified.length;
    expect(
      await context.service.requestRelease({
        ...scope,
        runId: "run-1",
        itemIds: [itemId],
        origin: BANK,
        pageVersion: "page-1",
        purpose: "登录查余额",
        background: false,
      }),
    ).toEqual({ kind: "ask_again" });
    expect(
      await context.service.requestNewLogin({
        ...scope,
        runId: "run-1",
        name: "shop.example",
        username: "shop@example.com",
        origin: BANK,
        pageVersion: "page-1",
        purpose: "注册账号",
        maximumLength: null,
      }),
    ).toEqual({ kind: "ask_again" });
    expect(context.notified.length).toBe(asked);
  });

  it("records the requests a key change closed", async () => {
    const context = await setup();
    const itemId = await withItem(context);
    const { outcome } = await pending(context, [itemId]);
    await context.service.applyDeviceChange(scope, context.phone.remove(itemId));
    expect((await outcome).kind).toBe("denied");
    expect((await context.service.usage(scope, itemId)).map((entry) => entry.outcome)).toEqual([
      "denied",
    ]);
  });
});
