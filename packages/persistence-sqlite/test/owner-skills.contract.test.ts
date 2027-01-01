import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OwnerSkill, OwnerSkillStorePort } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, schemaCatalog } from "../src/index.ts";
import { SqliteOwnerSkillOperations } from "../src/sqlite-owner-skill-operations.ts";
import { callByName } from "./support/call-by-name.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const OWNER = "owner-skills";
const AGENT = "agent-skills";
const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T01:00:00.000Z";
const directories: string[] = [];

type Database = ReturnType<typeof openQualifiedDatabase>;
type Operations = ReturnType<typeof callByName>;
type SaveInput = Parameters<OwnerSkillStorePort["saveVersion"]>[0];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function open() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-owner-skills-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(databasePath);
  const database = openQualifiedDatabase(databasePath);
  for (const [owner, agent] of [
    [OWNER, AGENT],
    ["owner-other", "agent-other"],
  ]) {
    database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(owner);
    database
      .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
      .run(agent, owner);
  }
  const operations = callByName(
    new SqliteOwnerSkillOperations(
      database,
      (code, message) => {
        throw new Error(`${code} ${message}`);
      },
      () => undefined,
    ),
  );
  return { database, operations };
}

function payload(database: Database, ref: string) {
  database
    .prepare(
      `INSERT INTO payloads (ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at, content_type)
       VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'fixture', 'fixture-key',
         'active', ?, 'application/json')`,
    )
    .run(ref, OWNER, AGENT, T0);
}

const scope = { ownerId: OWNER, agentId: AGENT };

function save(
  { database, operations }: Awaited<ReturnType<typeof open>>,
  call: string,
  expectedRevision: number | null,
  input: Partial<SaveInput> = {},
) {
  const refs = { contentRef: `content-${call}`, evidenceRef: `evidence-${call}` };
  for (const ref of Object.values(refs))
    if (!database.prepare("SELECT 1 FROM payloads WHERE ref = ?").get(ref)) payload(database, ref);
  return operations.execute("ownerSkill.saveVersion", {
    ...scope,
    id: "skill-expense",
    name: "expense-report",
    expectedRevision,
    ...refs,
    digest: "a".repeat(64),
    source: "owner_asked",
    runId: "run-1",
    toolCallId: call,
    now: T0,
    ...input,
  }) as Awaited<ReturnType<OwnerSkillStorePort["saveVersion"]>>;
}

const read = (operations: Operations) =>
  operations.execute("ownerSkill.read", { ...scope, id: "skill-expense" }) as
    | OwnerSkill
    | undefined;

describe("[ADR-0368] skills are kept in the product database, every change a new version", () => {
  it("numbers versions, keeps the old ones as they were and lets the owner go back to one", async () => {
    const store = await open();
    const { database, operations } = store;
    try {
      const first = save(store, "call-1", null);
      expect(first.skill).toMatchObject({ currentVersion: 1, enabled: true });
      const second = save(store, "call-2", first.skill.revision, { digest: "b".repeat(64) });
      expect(second.skill.currentVersion).toBe(2);
      expect(() =>
        database.prepare("UPDATE owner_skill_versions SET digest = ?").run("c".repeat(64)),
      ).toThrow("OWNER_SKILL_VERSION_IMMUTABLE");

      const back = operations.execute("ownerSkill.set", {
        ...scope,
        id: "skill-expense",
        name: "expense-report",
        expectedRevision: second.skill.revision,
        currentVersion: 1,
        enabled: false,
        now: T1,
      });
      expect(back).toMatchObject({ currentVersion: 1, enabled: false, updatedAt: T1 });
      expect(
        operations.execute("ownerSkill.listVersions", { ...scope, id: "skill-expense" }),
      ).toEqual([
        expect.objectContaining({
          version: 2,
          digest: "b".repeat(64),
          contentRef: "content-call-2",
        }),
        expect.objectContaining({
          version: 1,
          digest: "a".repeat(64),
          contentRef: "content-call-1",
        }),
      ]);
      const third = save(store, "call-3", (back as OwnerSkill).revision);
      expect(third.skill).toMatchObject({ currentVersion: 3, enabled: false });
    } finally {
      database.close();
    }
  });

  it("REVERSE: the same tool call saves once, and a write based on an outdated read is refused", async () => {
    const store = await open();
    try {
      const first = save(store, "call-1", null);
      expect(save(store, "call-1", null)).toEqual(first);
      expect(() => save(store, "call-2", null)).toThrow("PORT_CONFLICT");
      expect(() => save(store, "call-2", null, { id: "skill-second" })).toThrow(
        "PORT_CONFLICT Skill name is taken",
      );
      expect(() =>
        store.operations.execute("ownerSkill.set", {
          ...scope,
          id: "skill-expense",
          name: "expense-report",
          expectedRevision: first.skill.revision,
          currentVersion: 9,
          enabled: true,
          now: T1,
        }),
      ).toThrow("Skill version does not exist");
      expect(read(store.operations)).toEqual(first.skill);
    } finally {
      store.database.close();
    }
  });

  it("finds the versions saved in a set of runs, oldest first, and none of another agent's", async () => {
    const store = await open();
    try {
      const first = save(store, "call-1", null);
      save(store, "call-2", first.skill.revision, { runId: "run-2" });
      const found = (runIds: readonly string[], agentId = scope.agentId) =>
        (
          store.operations.execute("ownerSkill.versionsOfRuns", {
            ...scope,
            agentId,
            runIds,
          }) as readonly { readonly runId: string; readonly version: number }[]
        ).map(({ runId, version }) => [runId, version]);
      expect(found(["run-2", "run-1", "run-other"])).toEqual([
        ["run-1", 1],
        ["run-2", 2],
      ]);
      expect(found([])).toEqual([]);
      expect(found(["run-1"], "agent-other" as never)).toEqual([]);
    } finally {
      store.database.close();
    }
  });

  it("holds the switch of a skill that ships with Himawari without storing a copy of it", async () => {
    const { database, operations } = await open();
    try {
      expect(
        operations.execute("ownerSkill.set", {
          ...scope,
          id: "skill-documents",
          name: "documents",
          expectedRevision: null,
          currentVersion: null,
          enabled: false,
          now: T0,
        }),
      ).toMatchObject({ name: "documents", currentVersion: null, enabled: false });
      expect(
        operations.execute("ownerSkill.listVersions", { ...scope, id: "skill-documents" }),
      ).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("deleting for good leaves neither the versions, their payloads nor the reads", async () => {
    const store = await open();
    const { database, operations } = store;
    try {
      const { skill } = save(store, "call-1", null);
      const reading = { ...scope, name: "expense-report", version: 1, runId: "run-2" };
      for (const [toolCallId, now] of [
        ["read-1", T0],
        ["read-1", T0],
        ["read-2", T1],
      ])
        operations.execute("ownerSkill.recordRead", { ...reading, toolCallId, now });
      expect(operations.execute("ownerSkill.readCounts", { ...scope, before: null })).toEqual([
        { name: "expense-report", reads: 2, lastReadAt: T1 },
      ]);
      expect(operations.execute("ownerSkill.readCounts", { ...scope, before: T1 })).toEqual([
        { name: "expense-report", reads: 1, lastReadAt: T0 },
      ]);
      const remove = (expectedRevision: number) =>
        operations.execute("ownerSkill.remove", {
          ...scope,
          id: "skill-expense",
          expectedRevision,
        });
      expect(() => remove(skill.revision + 1)).toThrow("PORT_CONFLICT");
      expect(remove(skill.revision)).toBe(true);
      expect(remove(skill.revision)).toBe(false);
      for (const table of ["owner_skills", "owner_skill_versions", "skill_reads", "payloads"])
        expect(database.prepare(`SELECT 1 FROM ${table}`).all()).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("REVERSE: another owner sees none of it and cannot change it", async () => {
    const store = await open();
    try {
      const { skill } = save(store, "call-1", null);
      const other = { ownerId: "owner-other", agentId: "agent-other" };
      expect(store.operations.execute("ownerSkill.list", other)).toEqual([]);
      expect(
        store.operations.execute("ownerSkill.readVersion", {
          ...other,
          id: "skill-expense",
          version: 1,
        }),
      ).toBeUndefined();
      expect(
        store.operations.execute("ownerSkill.remove", {
          ...other,
          id: "skill-expense",
          expectedRevision: skill.revision,
        }),
      ).toBe(false);
      expect(read(store.operations)).toEqual(skill);
    } finally {
      store.database.close();
    }
  });

  it("catalogs every table the migration creates and says where the protected text is", async () => {
    const { database } = await open();
    try {
      const created = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'owner_skill%' OR name = 'skill_reads') ORDER BY name",
        )
        .all() as { name: string }[];
      const cataloged = schemaCatalog.filter(
        ({ productPort }) => productPort === "OwnerSkillStorePort",
      );
      expect(created.map(({ name }) => name)).toEqual(cataloged.map(({ table }) => table).sort());
      expect(created).toHaveLength(4);
      expect(
        cataloged
          .filter(({ encryption }) => encryption === "payload_reference")
          .map(({ table }) => table),
      ).toEqual(["owner_skill_versions"]);
    } finally {
      database.close();
    }
  });
});
