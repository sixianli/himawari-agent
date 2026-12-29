import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ADVISORY_REQUIREMENT_IDS } from "@himawari-agent/application/acceptance";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const directories: string[] = [];
const T0 = "2026-12-22T00:00:00.000Z";
const T1 = "2026-12-22T00:01:00.000Z";
const scope = { ownerId: "o", agentId: "a" } as never as { ownerId: never; agentId: never };

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function opened(requirementIds: readonly string[] = ["add", "remove"]) {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-acceptance-"));
  directories.push(stateRoot);
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  database.pragma("foreign_keys = OFF");
  database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
  database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
  const run = (id: string, thread: string) =>
    database
      .prepare(
        `INSERT INTO runs (id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
           status, created_at, updated_at)
         VALUES (?, 'o', 'a', ?, 's', ?, 1, 'running', ?, ?)`,
      )
      .run(id, thread, `trigger-${id}`, T0, T0);
  run("maker", "work");
  run("maker-again", "work");
  run("helper", "opened-by-maker");
  run("checker", "check");
  run("other-checker", "other-check");
  database
    .prepare(
      `INSERT INTO subthreads (thread_id, owner_id, agent_id, parent_thread_id, matter, open_key,
         opened_by_run_id, brief_ref, classification, status, created_at, updated_at)
       VALUES ('opened-by-maker', 'o', 'a', 'work', 'm', 'k', 'maker', 'b', 'private', 'open', ?, ?)`,
    )
    .run(T0, T0);
  const observed = (runId: string, call: string, outcome = "succeeded") =>
    database
      .prepare(
        `INSERT INTO tool_call_observations (owner_id, agent_id, run_id, tool_call_id, tool,
           outcome, duration_ms, occurred_at)
         VALUES ('o', 'a', ?, ?, 'bash', ?, 5, ?)`,
      )
      .run(runId, call, outcome, T0);
  observed("checker", "call-1");
  observed("checker", "call-2", "failed");
  observed("checker", "call-refused", "not_dispatched");
  observed("maker", "maker-call");
  database.close();
  const store = repository.acceptance();
  const begun = await store.begin({
    ...scope,
    id: "check-1",
    subject: { kind: "project_line", id: "work" },
    version: "commit-1",
    makerRunId: "maker",
    requirementsRef: "requirements",
    requirementIds,
    now: T0,
  });
  const report = (
    requirementId: string,
    outcome: "met" | "unmet" | "unchecked",
    calls: readonly string[],
    runId = "checker",
  ) =>
    store.report({
      ...scope,
      id: "check-1",
      runId,
      requirementId,
      outcome,
      reasonRef: `reason-${requirementId}`,
      evidence: calls.map((toolCallId) => ({
        kind: "command_output" as const,
        contentRef: `output-${toolCallId}`,
        toolCallId,
      })),
      now: T1,
    });
  const finish = (version: string | null = "commit-1") =>
    store.finish({
      ...scope,
      id: "check-1",
      version,
      unreportedReasonRef: "not-reported",
      now: T1,
    });
  return { repository, store, begun, report, finish };
}

describe(
  "[ADR-0366-D6][ADR-0369-D7] a piece of work only counts as done when someone else checked this version and showed evidence",
  { timeout: 30_000 },
  () => {
    it("passes when a separate run reports every requirement met with its own evidence", async () => {
      const { repository, store, begun, report, finish } = await opened();
      try {
        expect(begun).toMatchObject({
          status: "open",
          passed: false,
          requirementIds: ["add", "remove"],
        });
        expect(
          await store.addRun({ ...scope, id: "check-1", runId: "checker", now: T0 }),
        ).toMatchObject({ accepted: true });
        expect(await report("add", "met", ["call-1"])).toMatchObject({ accepted: true });
        expect(await report("remove", "met", ["call-1", "call-2"])).toMatchObject({
          accepted: true,
        });
        expect(await finish()).toMatchObject({
          accepted: true,
          check: {
            status: "finished",
            passed: true,
            results: [
              { requirementId: "add", outcome: "met", evidence: [{ toolCallId: "call-1" }] },
              { requirementId: "remove", outcome: "met", evidence: [{}, { toolCallId: "call-2" }] },
            ],
          },
        });
        expect(await report("add", "unmet", ["call-1"])).toEqual({
          accepted: false,
          reason: "ACCEPTANCE_CHECK_CLOSED",
        });
      } finally {
        await repository.close();
      }
    });

    it("refuses a result without evidence, with someone else's evidence, or for a requirement nobody asked for", async () => {
      const { repository, store, report, finish } = await opened();
      try {
        expect(await report("add", "met", ["call-1"])).toEqual({
          accepted: false,
          reason: "ACCEPTANCE_RUN_NOT_CHECKER",
        });
        await store.addRun({ ...scope, id: "check-1", runId: "checker", now: T0 });
        expect(await report("add", "met", [])).toEqual({
          accepted: false,
          reason: "ACCEPTANCE_EVIDENCE_MISSING",
        });
        expect(await report("add", "unmet", [])).toMatchObject({ accepted: false });
        for (const call of ["maker-call", "never-happened", "call-refused"])
          expect(await report("add", "met", [call])).toEqual({
            accepted: false,
            reason: "ACCEPTANCE_EVIDENCE_NOT_FROM_CHECK",
          });
        expect(await report("export", "met", ["call-1"])).toEqual({
          accepted: false,
          reason: "ACCEPTANCE_REQUIREMENT_UNKNOWN",
        });
        expect(await report("remove", "met", ["call-1"])).toMatchObject({ accepted: true });
        expect(await finish()).toMatchObject({
          check: {
            passed: false,
            results: [
              {
                requirementId: "add",
                outcome: "unchecked",
                reasonRef: "not-reported",
                runId: null,
              },
              { requirementId: "remove", outcome: "met" },
            ],
          },
        });
      } finally {
        await repository.close();
      }
    });

    it("still passes when all that is left are warnings that merging publishes something or loosens checks, but not when a real requirement failed too", async () => {
      for (const { add, passed } of [
        { add: "met", passed: true },
        { add: "unmet", passed: false },
      ] as const) {
        const { repository, store, report, finish } = await opened([
          "add",
          ...ADVISORY_REQUIREMENT_IDS,
        ]);
        try {
          await store.addRun({ ...scope, id: "check-1", runId: "checker", now: T0 });
          await report("add", add, ["call-1"]);
          for (const advice of ADVISORY_REQUIREMENT_IDS) await report(advice, "unmet", ["call-2"]);
          expect(await finish()).toMatchObject({ check: { status: "finished", passed } });
        } finally {
          await repository.close();
        }
      }
    });

    it("does not let the maker, its other runs or anything it opened check the work", async () => {
      const { repository, store } = await opened();
      try {
        for (const runId of ["maker", "maker-again", "helper"])
          expect(await store.addRun({ ...scope, id: "check-1", runId, now: T0 })).toEqual({
            accepted: false,
            reason: "ACCEPTANCE_CHECKER_IS_MAKER",
          });
        expect(
          await store.addRun({ ...scope, id: "check-1", runId: "no-such-run", now: T0 }),
        ).toMatchObject({ accepted: false });
      } finally {
        await repository.close();
      }
    });

    it("throws the results away when the work changed while it was being checked, and closes an older check when a new one starts", async () => {
      const { repository, store, report, finish } = await opened();
      try {
        await store.addRun({ ...scope, id: "check-1", runId: "checker", now: T0 });
        await report("add", "met", ["call-1"]);
        await report("remove", "met", ["call-1"]);
        expect(await finish("commit-2")).toMatchObject({
          check: { status: "void", passed: false },
        });
        const second = {
          ...scope,
          subject: { kind: "project_line" as const, id: "work" },
          version: null,
          makerRunId: "maker-again",
          requirementsRef: "requirements",
          requirementIds: ["add"],
          now: T1,
        };
        await store.begin({ ...second, id: "check-2" });
        await store.begin({ ...second, id: "check-3", now: "2026-12-22T00:02:00.000Z" });
        expect(
          (await store.list({ ...scope, subject: second.subject, limit: 10 })).map((check) => [
            check.id,
            check.status,
          ]),
        ).toEqual([
          ["check-3", "open"],
          ["check-2", "void"],
          ["check-1", "void"],
        ]);
        await expect(store.begin({ ...second, id: "check-3", version: "other" })).rejects.toThrow();
        const alongside = ["check-4", "check-5"];
        for (const id of alongside)
          await store.begin({ ...second, id, alongside, now: "2026-12-22T00:03:00.000Z" });
        const states = async () =>
          Object.fromEntries(
            (await store.list({ ...scope, subject: second.subject, limit: 10 })).map(
              ({ id, status }) => [id, status],
            ),
          );
        expect(await states()).toMatchObject({
          "check-3": "void",
          "check-4": "open",
          "check-5": "open",
        });
        await store.begin({ ...second, id: "check-6", now: "2026-12-22T00:04:00.000Z" });
        expect(await states()).toMatchObject({ "check-4": "void", "check-5": "void" });
      } finally {
        await repository.close();
      }
    });
  },
);
