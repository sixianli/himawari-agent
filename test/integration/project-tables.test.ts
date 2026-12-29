import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { openQualifiedDatabase, schemaCatalog } from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { expect, it } from "vitest";

const ON_GITHUB = [
  "project_merges",
  "project_planned_lines",
  "project_planned_waits",
  "project_pulls",
  "project_repositories",
];
const portOf = (table: string) => {
  if (ON_GITHUB.includes(table)) return "ProjectGithubStorePort";
  return table.startsWith("project") ? "ProjectStorePort" : "AcceptanceStorePort";
};

it("[ADR-0366] 每一张项目和验收的表都登记了归谁管、怎么加密、怎么删", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-project-tables-"));
  const file = path.join(directory, "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  try {
    const created = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND (name GLOB 'project*' OR name GLOB 'acceptance*') ORDER BY name",
      )
      .pluck()
      .all() as string[];
    expect(created).toEqual([
      "acceptance_checks",
      "acceptance_evidence",
      "acceptance_requirements",
      "acceptance_results",
      "acceptance_runs",
      "project_coordinators",
      "project_drops",
      "project_final_reserves",
      "project_letters",
      "project_limits",
      "project_lines",
      "project_merges",
      "project_notes",
      "project_orders",
      "project_planned_lines",
      "project_planned_waits",
      "project_pulls",
      "project_questions",
      "project_repositories",
      "project_runs",
      "project_sayings",
      "project_versions",
      "project_words",
      "projects",
    ]);
    for (const name of created)
      expect(schemaCatalog.find(({ table }) => table === name)).toMatchObject({
        productPort: portOf(name),
      });
  } finally {
    database.close();
    await rm(directory, { recursive: true });
  }
});
