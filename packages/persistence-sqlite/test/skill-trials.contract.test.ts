import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SkillTrial, SkillTrialGrade, SkillTrialStorePort } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, schemaCatalog } from "../src/index.ts";
import { SqliteOwnerSkillOperations } from "../src/sqlite-owner-skill-operations.ts";
import { SqliteSkillTrialOperations } from "../src/sqlite-skill-trial-operations.ts";
import { callByName } from "./support/call-by-name.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const OWNER = "owner-trials";
const AGENT = "agent-trials";
const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T01:00:00.000Z";
const T2 = "2026-12-23T00:00:00.000Z";
const directories: string[] = [];

type Database = ReturnType<typeof openQualifiedDatabase>;
type OpenInput = Parameters<SkillTrialStorePort["open"]>[0];
type GradeInput = Parameters<SkillTrialStorePort["grade"]>[0];
type SettleInput = Parameters<SkillTrialStorePort["settle"]>[0];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

function payload(database: Database, ref: string) {
  database
    .prepare(
      `INSERT OR IGNORE INTO payloads (ref, owner_id, agent_id, classification, storage_kind,
        ciphertext, content_digest, encryption_algorithm, key_ref, lifecycle_state, created_at,
        content_type)
       VALUES (?, ?, ?, 'private', 'sqlite_blob', X'00', 'sha256:x', 'fixture', 'fixture-key',
         'active', ?, 'application/json')`,
    )
    .run(ref, OWNER, AGENT, T0);
}

const scope = { ownerId: OWNER, agentId: AGENT };

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-skill-trials-"));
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
  const fail = (code: string, message: string): never => {
    throw new Error(`${code} ${message}`);
  };
  const trials = callByName(new SqliteSkillTrialOperations(database, fail, () => undefined));
  const skills = callByName(new SqliteOwnerSkillOperations(database, fail, () => undefined));
  const open = (id: string, input: Partial<OpenInput> = {}) => {
    const refs = {
      contentRef: `content-${id}`,
      planRef: `plan-${id}`,
      evidenceRef: `evidence-${id}`,
    };
    for (const ref of Object.values(refs)) payload(database, ref);
    return trials.execute("skillTrial.open", {
      ...scope,
      id,
      name: "expense-report",
      source: "self_proposed",
      baseVersion: null,
      digest: "a".repeat(64),
      runId: "run-1",
      toolCallId: `call-${id}`,
      now: T0,
      ...refs,
      ...input,
    }) as SkillTrial;
  };
  const grade = (id: string, input: Partial<GradeInput> = {}) => {
    const gradeRef = input.gradeRef ?? `grade-${id}-${input.taskId ?? "same"}`;
    payload(database, gradeRef);
    return trials.execute("skillTrial.grade", {
      ...scope,
      id,
      taskId: "same",
      arm: "baseline",
      spentMicros: 100,
      now: T1,
      ...input,
      gradeRef,
    });
  };
  const settle = (id: string, input: Partial<SettleInput> = {}) => {
    payload(database, `result-${id}`);
    return trials.execute("skillTrial.settle", {
      ...scope,
      id,
      state: "better",
      resultRef: `result-${id}`,
      now: T1,
      ...input,
    }) as SkillTrial;
  };
  const list = (input: object = {}) =>
    trials.execute("skillTrial.list", {
      ...scope,
      state: null,
      name: null,
      ...input,
    }) as SkillTrial[];
  const grades = (id: string) =>
    trials.execute("skillTrial.grades", { ...scope, id }) as SkillTrialGrade[];
  const spent = (since: string, whose: object = scope) =>
    trials.execute("skillTrial.spentMicros", { ...whose, since });
  return { database, skills, open, grade, settle, list, grades, spent };
}

describe("[ADR-0368] trials of a skill", () => {
  it("opens one trial per tool call, grades each attempt once and settles it once", async () => {
    const f = await fixture();
    expect(f.open("trial-1")).toMatchObject({ state: "running", settledAt: null, createdAt: T0 });
    expect(f.open("trial-1", { now: T1 }).createdAt).toBe(T0);
    f.grade("trial-1");
    f.grade("trial-1", { gradeRef: "grade-again", spentMicros: 999 });
    f.grade("trial-1", { arm: "candidate", gradeRef: "grade-candidate", spentMicros: 50 });
    expect(f.grades("trial-1").map(({ arm, gradeRef }) => [arm, gradeRef])).toEqual([
      ["baseline", "grade-trial-1-same"],
      ["candidate", "grade-candidate"],
    ]);
    expect(f.settle("trial-1")).toMatchObject({ state: "better", settledAt: T1 });
    expect(f.settle("trial-1", { now: T2 }).settledAt).toBe(T1);
    expect(f.list({ state: "running" })).toEqual([]);
    expect(f.list({ name: "expense-report" })).toHaveLength(1);
  });

  it("REVERSE: an ended trial takes no more grades and does not end another way", async () => {
    const f = await fixture();
    f.open("trial-1");
    f.settle("trial-1", { state: "not_better" });
    expect(() => f.grade("trial-1")).toThrow("PORT_CONFLICT");
    expect(() => f.settle("trial-1", { state: "better" })).toThrow("PORT_CONFLICT");
    expect(() => f.settle("trial-2")).toThrow("PORT_CONFLICT");
    expect(() => f.open("trial-3", { source: "nowhere" as never })).toThrow();
    f.open("trial-4");
    expect(() => f.settle("trial-4", { state: "great" as never })).toThrow();
  });

  it("adds up what one owner's trials cost since a time, and nobody else's", async () => {
    const f = await fixture();
    f.open("trial-1");
    f.grade("trial-1", { spentMicros: 300, now: T0 });
    f.grade("trial-1", { taskId: "other", spentMicros: 20, now: T1 });
    expect(f.spent(T0)).toBe(320);
    expect(f.spent(T1)).toBe(20);
    expect(f.spent(T2)).toBe(0);
    expect(f.spent(T0, { ownerId: "owner-other", agentId: "agent-other" })).toBe(0);
  });

  it("goes away with the skill the owner deletes, payloads included, and leaves others alone", async () => {
    const f = await fixture();
    f.open("trial-1");
    f.grade("trial-1");
    f.settle("trial-1");
    f.open("trial-2", { name: "meeting-notes" });
    const saved = f.skills.execute("ownerSkill.saveVersion", {
      ...scope,
      id: "skill-expense",
      name: "expense-report",
      expectedRevision: null,
      contentRef: "content-trial-1",
      evidenceRef: "evidence-trial-1",
      digest: "a".repeat(64),
      source: "self_proposed",
      runId: "run-1",
      toolCallId: "call-trial-1",
      now: T1,
    }) as { readonly skill: { readonly revision: number } };
    expect(
      f.skills.execute("ownerSkill.remove", {
        ...scope,
        id: "skill-expense",
        expectedRevision: saved.skill.revision,
      }),
    ).toBe(true);
    expect(f.list().map(({ id }) => id)).toEqual(["trial-2"]);
    expect(f.database.prepare("SELECT ref FROM payloads ORDER BY ref").pluck().all()).toEqual([
      "content-trial-2",
      "evidence-trial-2",
      "plan-trial-2",
    ]);
  });

  it("is listed in the schema catalog", () => {
    const names = schemaCatalog.map(({ table }) => table);
    for (const table of ["skill_trial_states", "skill_trials", "skill_trial_grades"])
      expect(names).toContain(table);
  });
});
