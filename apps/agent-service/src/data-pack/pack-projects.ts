import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import type { ProjectOrder } from "../production-project-work.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface PackedProjectLine {
  readonly matter: string;
  readonly status: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface PackedProjectOrder {
  readonly number: number;
  readonly agreedAt: string;
  readonly goal: string;
  readonly background: string;
  readonly avoid: string;
  readonly requirements: readonly string[];
}

export interface PackedProjectVersion {
  readonly number: number;
  readonly title: string;
  readonly createdAt: string;
}

export interface PackedProject {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly orders: readonly PackedProjectOrder[];
  readonly versions: readonly PackedProjectVersion[];
  readonly lines: readonly PackedProjectLine[];
}

export interface StoredTextReader {
  readonly shown: (text: string) => string;
  readonly read: (ref: string) => Promise<unknown | null>;
  readonly missing: (name: string) => void;
}

type Stored<Row> = Row & { readonly contentRef: string };

const LINE_STATES: Readonly<Record<string, string>> = {
  open: "正在做",
  returned: "交了",
  stopped: "停了",
};

export async function listProjects(
  database: Database,
  scope: ExportScope,
  { shown, read, missing }: StoredTextReader,
): Promise<readonly PackedProject[]> {
  const { ownerId, agentId } = scope;
  const lines = database.prepare(
    `SELECT s.matter, s.status, l.created_at AS startedAt, s.updated_at AS updatedAt
    FROM project_lines l JOIN subthreads s ON s.thread_id = l.thread_id
    WHERE l.project_id = ? AND l.checks_thread_id IS NULL
    ORDER BY l.created_at, l.thread_id`,
  );
  const orders = database.prepare(
    `SELECT number, agreed_at AS agreedAt, content_ref AS contentRef
    FROM project_orders WHERE project_id = ? ORDER BY number`,
  );
  const versions = database.prepare(
    `SELECT number, created_at AS createdAt, title_ref AS contentRef
    FROM project_versions WHERE project_id = ? ORDER BY number`,
  );
  const projects = database
    .prepare(
      `SELECT id, name, created_at AS createdAt FROM projects
      WHERE owner_id = ? AND agent_id = ? ORDER BY created_at, id`,
    )
    .all(ownerId, agentId) as Pick<PackedProject, "id" | "name" | "createdAt">[];
  const packed: PackedProject[] = [];
  for (const project of projects) {
    const name = shown(project.name);
    const placed: PackedProjectOrder[] = [];
    for (const { contentRef, ...row } of orders.all(project.id) as Stored<
      Pick<PackedProjectOrder, "number" | "agreedAt">
    >[]) {
      const order = (await read(contentRef)) as ProjectOrder | null;
      if (order === null) {
        missing(`项目“${name}”的第 ${row.number} 份开工单`);
        continue;
      }
      placed.push({
        ...row,
        goal: shown(order.goal),
        background: shown(order.background),
        avoid: shown(order.avoid),
        requirements: order.requirements.map(({ text }) => shown(text)),
      });
    }
    const made: PackedProjectVersion[] = [];
    for (const { contentRef, ...row } of versions.all(project.id) as Stored<
      Pick<PackedProjectVersion, "number" | "createdAt">
    >[]) {
      const title = (await read(contentRef)) as string | null;
      if (title === null) missing(`项目“${name}”第 ${row.number} 版的说明`);
      made.push({ ...row, title: title === null ? "" : shown(title) });
    }
    packed.push({
      ...project,
      name,
      orders: placed,
      versions: made,
      lines: (lines.all(project.id) as PackedProjectLine[]).map((line) => ({
        ...line,
        matter: shown(line.matter),
      })),
    });
  }
  return packed;
}

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

const listed = (title: string, items: readonly string[]) =>
  items.length === 0 ? [] : [`${title}：`, "", ...items.map((item) => `- ${item}`), ""];

export function projectText({ orders, versions, lines }: PackedProject): string {
  const order = orders.at(-1);
  return [
    ...(order
      ? [
          `目标：${order.goal}`,
          "",
          ...(order.background === "" ? [] : [`背景：${order.background}`, ""]),
          ...(order.avoid === "" ? [] : [`不要做的：${order.avoid}`, ""]),
          ...listed("要求", order.requirements.map(oneLine)),
        ]
      : []),
    ...listed(
      "版本",
      versions.map(({ number, title, createdAt }) =>
        [`第 ${number} 版`, oneLine(title), createdAt.slice(0, 10)].filter(Boolean).join(" · "),
      ),
    ),
    ...listed(
      "分出去做的事",
      lines.map(({ matter, status }) => `${oneLine(matter)}（${LINE_STATES[status] ?? status}）`),
    ),
  ]
    .join("\n")
    .trimEnd();
}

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
        projectText(project),
        "",
      ]),
  ].join("\n");
}
