import {
  ApplicationPortError,
  type ClockPort,
  type GatewayV2QueryContext,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  ContractValidationError,
  type GatewayV2Command,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import type { ProductionProjectFiles } from "./production-project-files.js";
import type { ProjectGithub, ProjectGithubPage, PullCheck } from "./production-project-github.js";
import type { ProjectRepository } from "./production-project-repository.js";
import {
  type ProductionProjectWork,
  type ProjectLinePage,
  type ProjectPage,
  ProjectToolError,
} from "./production-project-work.js";
import type { ProductionProjects } from "./production-projects.js";

export const PRODUCTION_PROJECT_OPERATIONS = Object.freeze([
  "projects.list.read",
  "projects.page.read",
  "projects.check.read",
  "projects.changes.read",
  "projects.files.read",
  "projects.output.read",
  "projects.line.read",
  "projects.line.changes.read",
  "projects.line.output.read",
  "projects.github.read",
  "projects.merge",
  "projects.auto_merge.set",
] as const);

type ProjectQuery = Extract<
  GatewayV2Query,
  { readonly type: (typeof PRODUCTION_PROJECT_OPERATIONS)[number] }
>;

export interface ProductionProjectsControlOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly files?: Pick<ProductionProjectFiles, "shown">;
  readonly work: Pick<
    ProductionProjectWork,
    "evidence" | "line" | "merge" | "page" | "plan" | "setAutoMerge" | "summaries"
  >;
  readonly github?: Pick<ProjectGithub, "home" | "main">;
  readonly repository: Pick<ProjectRepository, "changes" | "read">;
  readonly lines: Pick<ProductionProjects, "commands">;
  readonly clock: ClockPort;
}

interface LineAsked {
  readonly projectId: string;
  readonly threadId: string;
}

const isProjectQuery = (query: GatewayV2Query): query is ProjectQuery =>
  (PRODUCTION_PROJECT_OPERATIONS as readonly string[]).includes(query.type);

const checksShown = (items: readonly PullCheck[]) =>
  items.map(({ name, url, state, redBefore }) => ({
    name: `${name.slice(0, 1000)}${redBefore ? "（开工前就没过）" : ""}`,
    url: url.startsWith("https://") && url.length <= 2048 ? url : null,
    state,
  }));
const pullShown = (pull: ProjectGithubPage["pull"]) =>
  pull && { ...pull, title: pull.title.slice(0, 1024), items: checksShown(pull.items) };
const requirementsShown = (requirements: ProjectPage["requirements"]) =>
  requirements.map(({ text, checked }) => ({
    text,
    outcome: checked?.outcome ?? null,
    reason: checked?.reason ?? null,
    check: checked ? { checkId: checked.checkId, number: checked.number } : null,
  }));

function versionBefore(page: ProjectPage, version: number | null): number | null {
  const latest = page.versions.at(-1)?.number ?? null;
  if (version === null) return latest;
  const before = page.versions.filter(({ number }) => number < version).at(-1);
  return before?.number ?? null;
}

export class ProductionProjectsControl {
  readonly #options: ProductionProjectsControlOptions;

  constructor(options: ProductionProjectsControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query, context?: GatewayV2QueryContext): Promise<GatewayV2Snapshot> {
    if (!isProjectQuery(query)) throw new Error("PROJECTS_OPERATION_NOT_INSTALLED");
    const { ownerId, agentId } = this.#options.configuration;
    if (
      context?.authentication?.ownerId !== ownerId ||
      query.scope.ownerId !== ownerId ||
      query.scope.agentId !== agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "PROJECTS_SCOPE_MISMATCH");
    return {
      ...query,
      kind: "snapshot",
      type: query.type.replace(/read$/u, "snapshot"),
      actor: { actorType: "system", actorId: "agent-service" },
      payload: { ...(await this.#answer(query)), generatedAt: this.#options.clock.now() },
    } as GatewayV2Snapshot;
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { work, configuration } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== configuration.ownerId ||
      command.scope.agentId !== configuration.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "PROJECTS_OWNER_REQUIRED");
    try {
      if (command.type === "projects.merge") {
        const { projectId, threadId, number, headCommit } = command.payload;
        await work.merge(projectId, threadId, number, headCommit);
        return { resultRef: `project-merge:${threadId}:${number}`, replayed: false };
      }
      if (command.type === "projects.auto_merge.set") {
        const { projectId, on } = command.payload;
        await work.setAutoMerge(projectId, on);
        return { resultRef: `project-auto-merge:${projectId}:${on}`, replayed: false };
      }
    } catch (error) {
      if (!(error instanceof ProjectToolError)) throw error;
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, error.code);
    }
    throw new Error("PROJECTS_OPERATION_NOT_INSTALLED");
  }

  #answer(query: ProjectQuery): Promise<object> {
    switch (query.type) {
      case "projects.list.read":
        return this.#list();
      case "projects.page.read":
        return this.#page(query.payload.projectId);
      case "projects.check.read":
        return this.#check(query.payload);
      case "projects.changes.read":
        return this.#changes(query.payload);
      case "projects.files.read":
        return this.#files(query.payload);
      case "projects.output.read":
        return this.#output(query.payload);
      case "projects.line.read":
        return this.#lineRead(query.payload);
      case "projects.line.changes.read":
        return this.#lineChanges(query.payload);
      case "projects.line.output.read":
        return this.#lineOutput(query.payload);
      case "projects.github.read":
        return this.#github(query.payload);
    }
  }

  async #list() {
    const projects = await this.#options.work.summaries();
    return {
      projects: projects.map(({ id, name, state, updatedAt }) => ({
        projectId: id,
        name,
        state,
        updatedAt,
      })),
    };
  }

  async #page(projectId: string) {
    const { record, line, lines, opens, requirements, versions, github, name, state, updatedAt } =
      await this.#known(projectId);
    return {
      projectId,
      name,
      state,
      updatedAt,
      threadId: line?.threadId ?? null,
      program: versions.at(-1)?.program ?? null,
      requirements: requirementsShown(requirements),
      lines: lines.map(({ after, ...shown }) => ({
        ...shown,
        after: lines.find((one) => one.threadId === after)?.title ?? null,
      })),
      versions,
      opens,
      github: github && { ...github, pull: pullShown(github.pull) },
      spentMicros: record.spentMicros,
      orderSpentMicros: record.spentMicros - (record.order?.spentBeforeMicros ?? 0),
      budgetMicros: record.order?.budgetMicros ?? null,
      plan: await this.#options.work.plan(projectId),
      files: (await this.#options.files?.shown(projectId)) ?? { given: [], made: [] },
    };
  }

  async #check(asked: {
    readonly projectId: string;
    readonly checkId: string;
    readonly number: number;
  }) {
    const item = await this.#options.work.evidence(asked.projectId, asked.checkId, asked.number);
    if (!item) throw new ContractValidationError("payload.checkId", "check is not known");
    return {
      ...asked,
      text: item.requirement.text,
      outcome: item.outcome,
      reason: item.reason,
      evidence: item.evidence.map(({ kind, content }) => ({
        kind,
        title: content.title,
        text: content.text ?? null,
        images: (content.images ?? []).map(({ mimeType, data }) => ({ mediaType: mimeType, data })),
      })),
    };
  }

  async #changes(asked: { readonly projectId: string; readonly version: number | null }) {
    const page = await this.#known(asked.projectId);
    const line = this.#line(page, asked.version);
    const home = await this.#options.github?.home(asked.projectId);
    const since = home ? null : versionBefore(page, asked.version);
    return {
      ...asked,
      since,
      files: await this.#options.repository.changes(
        line,
        since,
        asked.version,
        home?.defaultBranch,
      ),
    };
  }

  async #lineRead(asked: LineAsked) {
    const { title, state, after, repairsMain, updatedAt, branch, conflict, fixes, ...found } =
      await this.#knownLine(asked);
    return {
      ...asked,
      title,
      state,
      after,
      repairsMain,
      updatedAt,
      branch,
      requirements: requirementsShown(found.requirements),
      pull: pullShown(found.pull),
      conflict: conflict?.theirs
        ? {
            theirs: conflict.theirs,
            ours: conflict.ours,
            together: conflict.together || null,
            question: conflict.question || null,
            choices: conflict.choices,
          }
        : null,
      fixes,
      steps: found.steps,
      takenOver: found.takenOver,
      letters: found.letters.map(({ unanswered, ...letter }) => ({
        ...letter,
        answered: unanswered !== true,
      })),
    };
  }

  async #lineChanges(asked: LineAsked) {
    const { line } = await this.#knownLine(asked);
    const home = await this.#options.github?.home(asked.projectId);
    return {
      ...asked,
      files: await this.#options.repository.changes(line, null, null, home?.defaultBranch),
    };
  }

  async #lineOutput(asked: LineAsked) {
    const { line } = await this.#knownLine(asked);
    return { ...asked, commands: this.#options.lines.commands(line.threadId) };
  }

  async #github(asked: { readonly projectId: string }) {
    const found = await this.#options.github?.main(asked.projectId);
    if (!found) throw new ContractValidationError("payload.projectId", "project is not on GitHub");
    return {
      ...asked,
      ...found,
      items: checksShown(found.items),
      merged: found.merged.map((one) => ({ ...one, title: one.title.slice(0, 1024) })),
    };
  }

  async #knownLine({ projectId, threadId }: LineAsked): Promise<ProjectLinePage> {
    const line = await this.#options.work.line(projectId, threadId);
    if (!line) throw new ContractValidationError("payload.threadId", "line is not known");
    return line;
  }

  async #files(asked: {
    readonly projectId: string;
    readonly version: number | null;
    readonly path: string;
  }) {
    const page = await this.#known(asked.projectId);
    const line = this.#line(page, asked.version);
    return {
      ...asked,
      ...(await this.#options.repository.read(line, asked.version, asked.path)),
    };
  }

  async #output(asked: { readonly projectId: string }) {
    const { line } = await this.#known(asked.projectId);
    return { ...asked, commands: line ? this.#options.lines.commands(line.threadId) : [] };
  }

  #line({ line, versions, record }: ProjectPage, version: number | null) {
    const made = versions.find(({ number }) => number === version);
    const found = made ? record.lines.find(({ threadId }) => threadId === made.threadId) : line;
    if (!found || (version !== null && !made))
      throw new ContractValidationError("payload.version", "version is not known");
    return found;
  }

  async #known(projectId: string): Promise<ProjectPage> {
    const page = await this.#options.work.page(projectId);
    if (!page) throw new ContractValidationError("payload.projectId", "project is not known");
    return page;
  }
}
