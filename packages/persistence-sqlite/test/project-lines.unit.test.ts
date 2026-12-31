import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openQualifiedDatabase, SqliteProductStateRepository } from "../src/index.ts";
import { copyMigratedDatabase } from "./support/migrated-database.ts";

const scope = { ownerId: "o", agentId: "a" } as never as { ownerId: never; agentId: never };
const at = (minute: number) => `2026-12-29T00:${String(minute).padStart(2, "0")}:00.000Z`;
const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function opened() {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-project-lines-"));
  cleanups.push(() => rm(stateRoot, { recursive: true, force: true }));
  const file = path.join(stateRoot, "product.sqlite");
  await copyMigratedDatabase(file);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(file);
  cleanups.push(async () => database.close());
  database.pragma("foreign_keys = OFF");
  database.pragma("ignore_check_constraints = ON");
  const insert = (table: string, given: Record<string, string | number | null>) => {
    const columns = database.pragma(`table_info(${table})`) as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    const row = Object.fromEntries(
      columns.flatMap(({ name, type, notnull, dflt_value }) => {
        if (name in given) return [[name, given[name]]];
        if (notnull === 0 || dflt_value !== null) return [];
        return [[name, type === "TEXT" ? "-" : 1]];
      }),
    );
    const names = Object.keys(row);
    database
      .prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map((name) => `@${name}`)})`)
      .run(row);
  };
  insert("owners", { id: "o", revision: 0 });
  insert("agents", { id: "a", owner_id: "o", revision: 0 });
  await repository
    .projects()
    .create({ ...scope, projectId: "shop", projectName: "shop", now: at(0) });
  insert("project_lines", {
    thread_id: "line",
    project_id: "shop",
    owner_id: "o",
    agent_id: "a",
    requirements_ref: "first",
    created_at: at(0),
  });
  const run = (id: string, minute: number, status: string, refused?: number) => {
    insert("runs", {
      id,
      owner_id: "o",
      agent_id: "a",
      thread_id: "line",
      trigger_id: `trigger-${id}`,
      status,
      created_at: at(minute),
      updated_at: at(minute),
    });
    insert("model_invocation_identities", {
      owner_id: "o",
      agent_id: "a",
      run_id: id,
      invocation_id: `call-${id}`,
      budget_operation_key: `call-${id}`,
      settled_at: at(minute),
    });
    if (refused !== undefined)
      insert("model_invocation_rejections", {
        owner_id: "o",
        agent_id: "a",
        invocation_id: `call-${id}`,
        http_status: refused,
        rejected_at: at(minute),
      });
  };
  return { repository, run, insert };
}

describe("[ADR-0414] 一件的步骤清单、合并方式和怎么停下的", () => {
  it("步骤清单只换掉自己读过的那一份；反向：别人先改过就不写，不盖掉", async () => {
    const { repository } = await opened();
    const projects = repository.projects();
    const change = (requirementsRef: string, insteadOf?: string) =>
      projects.setRequirements({
        ...scope,
        threadId: "line",
        requirementsRef,
        ...(insteadOf === undefined ? {} : { insteadOf }),
      });
    const kept = async () =>
      (await projects.readLine({ ...scope, threadId: "line" }))?.requirementsRef;
    expect(await change("second", "first")).toBe(true);
    expect(await change("third", "first")).toBe(false);
    expect(await kept()).toBe("second");
    expect(await change("fourth")).toBe(true);
    expect(await kept()).toBe("fourth");
  });

  it("放在已有仓库里的项目也默认自己合，关掉以后就不合", async () => {
    const { repository } = await opened();
    const github = repository.projectGithub();
    const home = { ...scope, projectId: "shop" };
    const connected = await github.connect({
      ...home,
      repository: "owner/shop",
      defaultBranch: "main",
      madeHere: false,
      now: at(1),
    });
    expect(connected).toMatchObject({ madeHere: false, autoMerge: true });
    await github.setAutoMerge({ ...home, on: false });
    expect(await github.repository(home)).toMatchObject({ autoMerge: false });
  });

  it.each<[string, readonly Record<string, string | number | null>[], boolean]>([
    ["又有话在排队", [{ status: "queued" }], true],
    ["那句话正在开工，还没记上是哪一轮", [{ status: "running" }], true],
    ["反向：没有新的话", [], false],
    ["反向：只剩叫起这一轮的那句话还没收尾", [{ status: "running", run_id: "made" }], false],
    ["反向：话已经办完", [{ status: "done" }], false],
    ["反向：用户自己在这条线里说的，另外回他", [{ status: "queued", from_owner: 1 }], false],
    ["反向：话是给别的线的", [{ status: "queued", thread_id: "another" }], false],
  ])("[I-270101-zgot] 做完以后有没有人又叫它做：%s", async (_name, events, told) => {
    const { repository, run, insert } = await opened();
    run("made", 1, "completed");
    for (const event of events)
      insert("inbox_events", {
        owner_id: "o",
        agent_id: "a",
        thread_id: "line",
        from_owner: 0,
        created_at: at(2),
        ...event,
      });
    const since = (runId: string) =>
      repository.projects().toldMoreSince({ ...scope, threadId: "line", runId });
    expect(await since("made")).toBe(told);
    run("later", 3, "completed");
    expect(await since("made")).toBe(true);
    insert("triggers", { id: "trigger-later", source_type: "user_message" });
    expect(await since("made")).toBe(told);
  });

  it("额度用完停下的写明几点，不算它自己做坏的；反向：别的失败照样算，做成一次就重新数", async () => {
    const { repository, run } = await opened();
    const ended = () => repository.projects().listEndedRuns({ ...scope, kind: "project" });
    run("broke-before", 1, "failed", 500);
    run("worked", 2, "completed");
    run("broke", 3, "failed", 500);
    run("no-quota", 4, "failed", 429);
    expect(await ended()).toEqual([
      {
        threadId: "line",
        runId: "no-quota",
        status: "failed",
        failuresInARow: 2,
        brokeInARow: ["broke"],
        modelRefusedAt: at(4),
      },
    ]);
    run("broke-again", 5, "failed");
    expect(await ended()).toMatchObject([
      { failuresInARow: 3, brokeInARow: ["broke", "broke-again"], modelRefusedAt: null },
    ]);
  });
});
