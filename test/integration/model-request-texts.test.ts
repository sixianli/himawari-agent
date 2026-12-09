import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
  schemaCatalog,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionModelRequestTexts } from "../../apps/agent-service/src/production-model-request-texts.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const OWNER_ID = createOwnerId("owner-request-texts");
const AGENT_ID = createAgentId("agent-request-texts");
const scope = { ownerId: OWNER_ID, agentId: AGENT_ID };
const DAY_1 = "2026-11-01T00:00:00.000Z";
const DAY_20 = "2026-11-20T00:00:00.000Z";
const DAY_40 = "2026-12-11T00:00:00.000Z";
const SYSTEM_TEXT = "# 你是谁\n你是 Himawari。";
const OWNER_TEXT = "明天东京天气怎么样？";

function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

describe("[MRT-1] kept request texts", () => {
  useSqliteContractExecution("direct");
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  async function open() {
    const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-request-texts-"));
    directories.push(stateRoot);
    const databasePath = path.join(stateRoot, "product.sqlite");
    const database = openQualifiedDatabase(databasePath);
    applyMigrations(database, await loadBundledMigrations());
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(AGENT_ID, OWNER_ID);
    database.close();
    const repository = await SqliteProductStateRepository.open({
      stateRoot,
      minimumFreeBytes: 0,
      now: () => DAY_1,
    });
    let now = DAY_1;
    const texts = new ProductionModelRequestTexts({
      ...scope,
      index: repository.modelRequestTexts(),
      payloads: repository.payloadStore(OWNER_ID, AGENT_ID),
      protector: new EnvelopePayloadProtector({
        keys: new InMemoryDevelopmentSecretSource({
          "request-texts-test@v1": new Uint8Array(32).fill(7),
        }),
        activeKey: { keyRef: "request-texts-test", kekVersion: "v1", dekVersion: "dek-v1" },
      }),
      clock: { now: () => now },
      retentionDays: 30,
    });
    return {
      repository,
      texts,
      setNow: (value: string) => {
        now = value;
      },
      rows: (sql: string) => {
        const reader = new Database(databasePath, { readonly: true });
        try {
          return reader.prepare(sql).all() as Record<string, unknown>[];
        } finally {
          reader.close();
        }
      },
    };
  }

  it("reads back each kept text while storing only ciphertext", async () => {
    const { repository, texts, rows } = await open();
    try {
      await texts.keep({
        ...scope,
        seenAt: DAY_1,
        texts: [
          { digest: digestOf(SYSTEM_TEXT), text: SYSTEM_TEXT },
          { digest: digestOf(OWNER_TEXT), text: OWNER_TEXT },
        ],
      });

      expect(await texts.read(digestOf(OWNER_TEXT))).toBe(OWNER_TEXT);
      expect(await texts.read(digestOf(SYSTEM_TEXT))).toBe(SYSTEM_TEXT);
      expect(await texts.read(digestOf("从没发过"))).toBeNull();
      const stored = rows("SELECT ciphertext FROM payloads WHERE ref LIKE 'model-request-text:%'");
      expect(stored).toHaveLength(2);
      for (const { ciphertext } of stored)
        expect(Buffer.from(ciphertext as Uint8Array).includes(Buffer.from(OWNER_TEXT))).toBe(false);
      expect(schemaCatalog.find((entry) => entry.table === "model_request_texts")).toMatchObject({
        productPort: "ModelRequestTextIndexPort",
        encryption: "metadata_only",
      });
    } finally {
      await repository.close();
    }
  });

  it("stores a text sent again only once and moves its last-seen time forward", async () => {
    const { repository, texts, rows } = await open();
    try {
      const entry = { digest: digestOf(SYSTEM_TEXT), text: SYSTEM_TEXT };
      await texts.keep({ ...scope, seenAt: DAY_1, texts: [entry] });
      await texts.keep({ ...scope, seenAt: DAY_20, texts: [entry] });

      expect(rows("SELECT first_seen_at, last_seen_at FROM model_request_texts")).toEqual([
        { first_seen_at: DAY_1, last_seen_at: DAY_20 },
      ]);
      expect(rows("SELECT ref FROM payloads WHERE ref LIKE 'model-request-text:%'")).toHaveLength(
        1,
      );
    } finally {
      await repository.close();
    }
  });

  it("forgets texts not sent within the retention days and keeps recent ones", async () => {
    const { repository, texts, setNow, rows } = await open();
    try {
      await texts.keep({
        ...scope,
        seenAt: DAY_1,
        texts: [{ digest: digestOf(OWNER_TEXT), text: OWNER_TEXT }],
      });
      await texts.keep({
        ...scope,
        seenAt: DAY_20,
        texts: [{ digest: digestOf(SYSTEM_TEXT), text: SYSTEM_TEXT }],
      });
      setNow(DAY_40);

      expect(await texts.sweep()).toBe(1);
      expect(await texts.read(digestOf(OWNER_TEXT))).toBeNull();
      expect(await texts.read(digestOf(SYSTEM_TEXT))).toBe(SYSTEM_TEXT);
      expect(rows("SELECT ref FROM payloads WHERE ref LIKE 'model-request-text:%'")).toHaveLength(
        1,
      );
      expect(await texts.sweep()).toBe(0);
    } finally {
      await repository.close();
    }
  });

  it("refuses an entry whose digest is not a 32-character hex digest", async () => {
    const { repository } = await open();
    try {
      await expect(
        repository.modelRequestTexts().record({
          ...scope,
          seenAt: DAY_1,
          entries: [{ digest: "not-a-digest", payloadRef: "model-request-text:x" }],
        }),
      ).rejects.toMatchObject({ code: "PORT_INVALID_OPERATION" });
    } finally {
      await repository.close();
    }
  });
});
