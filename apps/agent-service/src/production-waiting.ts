import {
  ApplicationPortError,
  type ApprovalRequest,
  type ClockPort,
  type ExternalMemoryProposalBatch,
  type McpMemorySyncStorePort,
  type McpSyncProjectView,
  PORT_ERROR_CODES,
  type ProductConfiguration,
} from "@himawari-agent/application";
import {
  type GatewayV2Query,
  type GatewayV2Snapshot,
  WAITING_PREVIEWS,
} from "@himawari-agent/gateway-contracts";
import {
  type McpAgentNames,
  mcpConnectionOfSubject,
  mcpConnectionSubject,
} from "./production-mcp-connections.js";
import type {
  ExternalProposalWithText,
  ProductionMcpMemoryWriter,
} from "./production-mcp-memory-writer.js";

export const PRODUCTION_WAITING_OPERATIONS = Object.freeze([
  "waiting.read",
  "waiting.agent.read",
  "waiting.handled.read",
  "waiting.batch.read",
] as const);

const PAGE = 100;
const HANDLED_BATCHES = 200;

export interface ProductionWaitingOptions {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly listApprovals: () => Promise<readonly ApprovalRequest[]>;
  readonly agents?: {
    readonly proposals: Pick<
      ProductionMcpMemoryWriter,
      "waiting" | "waitingPage" | "handledBatches" | "batchPage"
    >;
    readonly projects: Pick<McpMemorySyncStorePort, "overview">;
    readonly names: () => Promise<McpAgentNames>;
  };
  readonly clock: ClockPort;
}

type Project = Pick<
  McpSyncProjectView,
  "connectionId" | "connectionName" | "projectId" | "projectName"
>;

function readable(items: readonly ExternalProposalWithText[]) {
  return items.flatMap(({ id, text, receivedAt }) =>
    text === null ? [] : [{ proposalId: id, text, receivedAt }],
  );
}

function projectView({ connectionId, connectionName, projectId, projectName }: Project): Project {
  return { connectionId, connectionName, projectId, projectName };
}

function missing(): ApplicationPortError {
  return new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "WAITING_TARGET_NOT_FOUND");
}

export class ProductionWaitingControl {
  readonly #options: ProductionWaitingOptions;

  constructor(options: ProductionWaitingOptions) {
    this.#options = options;
  }

  #scope() {
    const { ownerId, agentId } = this.#options.configuration;
    return { ownerId, agentId };
  }

  async #projects(): Promise<readonly McpSyncProjectView[]> {
    return (await this.#options.agents?.projects.overview(this.#scope()))?.projects ?? [];
  }

  async #cards() {
    const now = Date.parse(this.#options.clock.now());
    const approvals = (await this.#options.listApprovals()).filter(
      ({ status, expiresAt }) => status === "pending" && Date.parse(expiresAt) > now,
    );
    const agents = (await this.#options.agents?.proposals.waiting()) ?? [];
    const allProjects = await this.#projects();
    const projects = allProjects.filter(
      ({ approval, connectionStatus, notes }) =>
        approval === "pending" && connectionStatus !== "revoked" && notes > 0,
    );
    return {
      agents,
      projects,
      allProjects,
      count: approvals.length + agents.length + projects.length,
    };
  }

  async count(): Promise<number> {
    return (await this.#cards()).count;
  }

  async revision(): Promise<string> {
    const { agents, allProjects, count } = await this.#cards();
    return JSON.stringify([
      count,
      agents.map(({ subjectRef, total, through }) => [subjectRef, total, through]),
      allProjects.map(({ connectionId, projectId, approval, notes }) => [
        connectionId,
        projectId,
        approval,
        notes,
      ]),
    ]);
  }

  async #waiting() {
    const { agents, projects, count } = await this.#cards();
    const names = await this.#options.agents?.names();
    return {
      count,
      agents: await Promise.all(
        agents.map(async ({ subjectRef, client, total, through, receivedAt }) => ({
          connectionId: mcpConnectionOfSubject(subjectRef),
          name: names?.of({ subjectRef, client }) ?? client,
          total,
          through,
          previews: readable(
            (
              await this.#options.agents?.proposals.waitingPage({
                subjectRef,
                after: 0,
                limit: WAITING_PREVIEWS,
              })
            )?.items ?? [],
          ).map(({ text }) => text),
          receivedAt,
        })),
      ),
      projects: projects.map((project) => ({
        ...projectView(project),
        notes: project.notes,
        createdAt: project.createdAt,
      })),
    };
  }

  async #agent(input: {
    readonly connectionId: string;
    readonly after: number;
    readonly through: number | null;
  }) {
    const { agents } = this.#options;
    const subjectRef = mcpConnectionSubject(input.connectionId);
    const waiting = (await agents?.proposals.waiting())?.find(
      (entry) => entry.subjectRef === subjectRef,
    );
    if (!agents || !waiting) throw missing();
    const through = input.through ?? waiting.through;
    const { items, total } = await agents.proposals.waitingPage({
      subjectRef,
      after: input.after,
      through,
      limit: PAGE,
    });
    return {
      connectionId: input.connectionId,
      name: (await agents.names()).of(waiting),
      total,
      through,
      items: readable(items),
      next: items.length === PAGE ? (items.at(-1)?.position ?? null) : null,
    };
  }

  async #handled() {
    const { agents } = this.#options;
    if (!agents) return { batches: [], projects: [] };
    const names = await agents.names();
    return {
      batches: (await agents.proposals.handledBatches(HANDLED_BATCHES)).map((batch) =>
        this.#batchView(batch, names),
      ),
      projects: (await this.#projects()).flatMap((project) =>
        project.approval === "pending" ||
        project.decidedAt === null ||
        project.connectionStatus === "revoked"
          ? []
          : [
              {
                ...projectView(project),
                approval: project.approval,
                decidedAt: project.decidedAt,
              },
            ],
      ),
    };
  }

  #batchView(batch: ExternalMemoryProposalBatch, names: McpAgentNames) {
    return {
      batchId: batch.batchId,
      connectionId: mcpConnectionOfSubject(batch.subjectRef),
      name: names.of(batch),
      saved: batch.committed,
      declined: batch.rejected,
      decidedAt: batch.decidedAt,
    };
  }

  async #batch(input: { readonly batchId: string; readonly after: number }) {
    const { agents } = this.#options;
    const page = await agents?.proposals.batchPage(input.batchId, {
      after: input.after,
      limit: PAGE,
    });
    const first = page?.members[0];
    if (!agents || !page || !first) throw missing();
    const count = (status: string) =>
      page.members.filter((member) => member.status === status).length;
    return {
      ...this.#batchView(
        {
          batchId: input.batchId,
          subjectRef: first.subjectRef,
          client: first.client,
          decidedAt: page.members.reduce(
            (latest, { decidedAt }) =>
              decidedAt !== null && decidedAt > latest ? decidedAt : latest,
            first.receivedAt,
          ),
          committed: count("committed"),
          rejected: count("rejected"),
        },
        await agents.names(),
      ),
      items: page.items.map(({ id, text, status }) => ({
        proposalId: id,
        text,
        outcome: status === "committed" ? ("saved" as const) : ("declined" as const),
      })),
      next: page.items.length === PAGE ? (page.items.at(-1)?.position ?? null) : null,
    };
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const generatedAt = this.#options.clock.now();
    const base = {
      ...query,
      kind: "snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
    } as const;
    switch (query.type) {
      case "waiting.read":
        return {
          ...base,
          type: "waiting.snapshot",
          payload: { ...(await this.#waiting()), generatedAt },
        };
      case "waiting.agent.read":
        return {
          ...base,
          type: "waiting.agent.snapshot",
          payload: { ...(await this.#agent(query.payload)), generatedAt },
        };
      case "waiting.handled.read":
        return {
          ...base,
          type: "waiting.handled.snapshot",
          payload: { ...(await this.#handled()), generatedAt },
        };
      case "waiting.batch.read":
        return {
          ...base,
          type: "waiting.batch.snapshot",
          payload: { ...(await this.#batch(query.payload)), generatedAt },
        };
      default:
        throw new Error("WAITING_OPERATION_NOT_INSTALLED");
    }
  }
}
