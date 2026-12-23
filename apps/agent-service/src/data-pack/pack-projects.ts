import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PackedProjectLine {
  readonly matter: string;
  readonly status: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface PackedProject {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lines: readonly PackedProjectLine[];
}

const LINE_STATES: Readonly<Record<string, string>> = {
  open: "正在做",
  returned: "交了",
  stopped: "停了",
};

export function listProjects(
  database: Database,
  scope: ExportScope,
  shown: (text: string) => string,
): readonly PackedProject[] {
  const { ownerId, agentId } = scope;
  const lines = database.prepare(
    `SELECT s.matter, s.status, l.created_at AS startedAt, s.updated_at AS updatedAt
    FROM project_lines l JOIN subthreads s ON s.thread_id = l.thread_id
    WHERE l.project_id = ? AND l.owner_id = ? AND l.agent_id = ?
    ORDER BY l.created_at, l.thread_id`,
  );
  const projects = database
    .prepare(
      `SELECT id, name, created_at AS createdAt FROM projects
      WHERE owner_id = ? AND agent_id = ? ORDER BY created_at, id`,
    )
    .all(ownerId, agentId) as Omit<PackedProject, "lines">[];
  return projects.map((project) => ({
    ...project,
    name: shown(project.name),
    lines: (lines.all(project.id, ownerId, agentId) as PackedProjectLine[]).map((line) => ({
      ...line,
      matter: shown(line.matter),
    })),
  }));
}

export const projectLines = ({ lines }: Pick<PackedProject, "lines">) =>
  lines.map(
    ({ matter, status }) => `- ${matter.replace(/\s+/gu, " ")}（${LINE_STATES[status] ?? status}）`,
  );

export function projectsMarkdown(projects: readonly PackedProject[], exportedAt: string): string {
  return [
    "# 项目",
    "",
    `到 ${exportedAt} 为止，共 ${projects.length} 个，新的在前。时间是世界时。项目里的文件在“照片和文件”里。`,
    "",
    ...projects
      .toReversed()
      .flatMap((project) => [
        `## ${project.name}`,
        "",
        `${project.createdAt.slice(0, 16).replace("T", " ")} 开始`,
        "",
        ...projectLines(project),
        "",
      ]),
  ].join("\n");
}
