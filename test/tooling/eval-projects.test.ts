import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCurrentTest } from "vitest/suite";
import {
  projectProgress,
  readProjects,
  refuseToOutlastTheTest,
  requireProjectModelsSocket,
  runInProject,
  unsettledLineEndings,
} from "../../scripts/evals/eval-projects.ts";
import { waitingToBuild } from "../../scripts/evals/project-github-exam.ts";
import { copyMigratedDatabase } from "../fixtures/sqlite-migrated-template.ts";

const AT = "2026-12-23T00:00:00.000Z";
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "eval-projects-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what the whole project evaluation reads", () => {
  it("refuses to run without the socket the project computers ask models through", () => {
    expect(() => requireProjectModelsSocket("")).toThrow("PROJECT_EVAL_MODELS_SOCKET_MISSING");
    expect(requireProjectModelsSocket("/run/models.sock")).toBe("/run/models.sock");
  });

  it("一道题最多等的时间比测试自己的时限还长，不花钱就先停下；反向：等得比时限短照常考", () => {
    expect(() => refuseToOutlastTheTest(240 * 60_000, 60 * 60_000)).toThrow(
      "EVAL_WAITS_LONGER_THAN_ITS_TEST",
    );
    expect(() => refuseToOutlastTheTest(240 * 60_000, 300 * 60_000)).not.toThrow();
  });

  it("时限读的是这场测试真正的那个数", () => {
    const own = getCurrentTest()?.timeout;
    expect(own).toBe(41_000);
    expect(() => refuseToOutlastTheTest(41_000, own)).toThrow("EVAL_WAITS_LONGER_THAN_ITS_TEST");
  }, 41_000);

  it("考到一半说得出做到哪了；反向：还没开始就说还没有", async () => {
    const file = path.join(root, "product.sqlite");
    await copyMigratedDatabase(file);
    expect(projectProgress(file)).toEqual(["等着开工 0 件", "各轮 还没有", "最后一次变动 还没有"]);
  });

  it("reads the making line, its versions and every check, not the checking line", async () => {
    const file = path.join(root, "product.sqlite");
    await copyMigratedDatabase(file);
    expect(readProjects(file)).toEqual([]);
    const database = new Database(file);
    database.pragma("foreign_keys = OFF");
    const insert = (table: string, row: Record<string, unknown>) =>
      database
        .prepare(
          `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
            .map(() => "?")
            .join(", ")})`,
        )
        .run(...Object.values(row));
    const scope = { owner_id: "owner", agent_id: "agent" };
    insert("projects", { id: "p", ...scope, name: "记账", created_at: AT });
    insert("project_lines", { thread_id: "make", project_id: "p", ...scope, created_at: AT });
    insert("project_lines", {
      thread_id: "look",
      project_id: "p",
      ...scope,
      checks_thread_id: "make",
      created_at: AT,
    });
    insert("acceptance_checks", {
      id: "c",
      ...scope,
      subject_kind: "project_line",
      subject_id: "make",
      maker_run_id: "run",
      requirements_ref: "ref",
      status: "finished",
      started_at: AT,
      ended_at: AT,
    });
    insert("acceptance_checks", {
      id: "whole",
      ...scope,
      subject_kind: "project_line",
      subject_id: "p",
      maker_run_id: "run",
      requirements_ref: "ref",
      status: "open",
      started_at: AT,
    });
    for (const [ordinal, requirement] of ["one", "two"].entries())
      insert("acceptance_requirements", {
        check_id: "c",
        requirement_id: requirement,
        ordinal: ordinal + 1,
      });
    insert("acceptance_results", {
      check_id: "c",
      requirement_id: "one",
      outcome: "met",
      reason_ref: "why",
      run_id: "run",
      recorded_at: AT,
    });
    database.close();
    expect(readProjects(file)).toEqual([
      {
        id: "p",
        name: "记账",
        line: "make",
        orders: 0,
        versions: 0,
        checks: [{ status: "finished", outcomes: ["met", "missing"] }],
        finalChecks: [{ status: "open", outcomes: [] }],
      },
    ]);
  });

  it("最后一件合进主分支、主分支的检查还在跑，考试就还不能收场；反向：检查跑完了才能", async () => {
    const file = path.join(root, "product.sqlite");
    await copyMigratedDatabase(file);
    expect(waitingToBuild(file)).toBe(false);
    const database = new Database(file);
    database.pragma("foreign_keys = OFF");
    try {
      database
        .prepare(
          `INSERT INTO project_merges (thread_id, number, state, accepted_commit, merged_commit,
             check_id, version, approved_by_owner, run_id, result_ref, accepted_at, merged_at)
           VALUES ('make', 86, 'merged', 'aaaaaaa', 'bbbbbbb', 'c', 6, 0, 'run', 'ref', @at, @at)`,
        )
        .run({ at: AT });
      expect(waitingToBuild(file)).toBe(true);
      database.prepare("UPDATE project_merges SET main_checked_at = ?").run(AT);
      expect(waitingToBuild(file)).toBe(false);
    } finally {
      database.close();
    }
  });

  it("counts a line whose latest run ended before anyone took it further, and nothing else", async () => {
    const file = path.join(root, "product.sqlite");
    await copyMigratedDatabase(file);
    const database = new Database(file);
    database.pragma("foreign_keys = OFF");
    try {
      database.exec(`CREATE TEMP TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT);
        INSERT INTO runs VALUES ('old', 'make', 'completed', '1'), ('new', 'make', 'running', '2');`);
      database
        .prepare(
          "INSERT INTO project_lines (thread_id, project_id, owner_id, agent_id, created_at) VALUES ('make', 'p', 'owner', 'agent', ?)",
        )
        .run(AT);
      expect(unsettledLineEndings(database)).toBe(0);
      database.exec("UPDATE runs SET status = 'completed' WHERE id = 'new'");
      expect(unsettledLineEndings(database)).toBe(1);
      database.exec("UPDATE project_lines SET reported_run_id = 'new'");
      expect(unsettledLineEndings(database)).toBe(0);
    } finally {
      database.close();
    }
  });

  it("runs the command on a clean copy of what was committed, with files the project never saw", async () => {
    const work = path.join(root, "work");
    mkdirSync(work);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: work });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "空的");
    execFileSync("bash", ["-c", "echo 没提交 > left.txt"], { cwd: work });
    const computers = {
      exec: async ({ argv }: { readonly argv: readonly string[] }) => ({
        exitCode: 0,
        stdout: execFileSync(argv[0] as string, argv.slice(1), {
          env: { ...process.env, HOME: root },
        }),
        stderr: new Uint8Array(),
        truncated: false,
      }),
    };
    const ran = await runInProject(
      computers,
      { ownerId: "owner", project: "p", line: "make" },
      { files: { "data/new.txt": "没见过的\n" }, command: "cat data/new.txt; ls", printsLines: [] },
    );
    expect(ran).toEqual({ exitCode: 0, printed: "没见过的\ndata\n", complained: "" });
  });
});
