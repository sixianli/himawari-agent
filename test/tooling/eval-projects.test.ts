import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readProjects,
  requireProjectModelsSocket,
  runInProject,
  unsettledLineEndings,
} from "../../scripts/evals/eval-projects.ts";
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
      },
    ]);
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
