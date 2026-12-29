import type {
  ActionLedgerStorePort,
  ClockPort,
  PayloadProtectorPort,
  PayloadStorePort,
  ProductConfiguration,
  StandingRequestConfirmation,
  StandingRequestQuestion,
  ThreadRepositoryPort,
  ToolActionRegistry,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { SOUL_FACTORY } from "@himawari-agent/prompt-catalog";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import { MemoryWriteError, type ProductionMemoryWriter } from "./production-memory-write.js";
import { ProductionSoulBook } from "./production-soul-book.js";
import { ProductionSoulControl } from "./production-soul-control.js";
import {
  type AcceptedSoulProposal,
  ProductionSoulProposals,
  SOUL_PROPOSE_CAPABILITY_REF,
} from "./production-soul-proposals.js";
import { SoulReports } from "./production-soul-reports.js";
import { ProductionSoulWriter, SOUL_UPDATE_CAPABILITY_REF } from "./production-soul-writer.js";

const ACCEPT_BUTTON = "照这样改";

export interface SoulServices {
  readonly book: ProductionSoulBook;
  readonly writer: ProductionSoulWriter;
  readonly proposals: ProductionSoulProposals;
  readonly reports: SoulReports;
  readonly control: ProductionSoulControl;
  start(): void;
}

function rowFor(registry: ToolActionRegistry, capabilityRef: string) {
  const row = registry.forCapability(capabilityRef);
  if (!row) throw new Error(`SOUL_TOOL_ROW_MISSING:${capabilityRef}`);
  return row;
}

export function createProductionSoul(input: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId">;
  readonly repository: Pick<
    SqliteProductStateRepository,
    "soul" | "actionLedger" | "productMemoryState"
  >;
  readonly authorization: ConstructorParameters<typeof ProductionSoulProposals>[0]["approvals"];
  readonly threads: Pick<ThreadRepositoryPort, "read" | "listMessages" | "readMain">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize">;
  readonly registry: ToolActionRegistry;
  readonly memory: Pick<ProductionMemoryWriter, "ruleText" | "forget" | "planUndoForget">;
  readonly standingRequest?: (
    question: StandingRequestQuestion,
  ) => Promise<StandingRequestConfirmation>;
  readonly threadOf: (runId: string) => Promise<string | null | undefined>;
  readonly factory?: string;
  readonly onFailure: (step: string, error: unknown) => void;
}): SoulServices {
  const { configuration, repository, threads, payloads, protector, clock, registry, memory } =
    input;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const factory = input.factory ?? SOUL_FACTORY.text;
  const store = repository.soul();
  const book = new ProductionSoulBook({ scope, store, payloads, protector, clock, factory });
  const ledger: Pick<ActionLedgerStorePort, "record" | "settle"> = repository.actionLedger();
  const updateRow = rowFor(registry, SOUL_UPDATE_CAPABILITY_REF);
  const reports = new SoulReports({
    factory,
    olderRules: async () => {
      const first = (await book.versions()).at(-1);
      const active = await repository
        .productMemoryState()
        .listActive(configuration.ownerId, configuration.agentId);
      return active.some(
        ({ attributes, recordedAt, updatedAt }) =>
          attributes?.category === "rule" &&
          first !== undefined &&
          (recordedAt ?? updatedAt) < first.createdAt,
      );
    },
  });
  const record = async ({ proposal }: AcceptedSoulProposal, approvalId: string) => {
    const threadId = await input.threadOf(proposal.runId);
    if (!threadId) throw new Error("SOUL_PROPOSAL_THREAD_MISSING");
    const at = clock.now();
    const words = (locale: "zh" | "en" | "ja") => updateRow.detail({}, locale);
    await ledger.record({
      ...scope,
      id: `soul-accepted:${proposal.id}`,
      runId: proposal.runId,
      toolCallId: proposal.toolCallId,
      step: null,
      threadId,
      tool: updateRow.tool,
      capabilityRef: SOUL_UPDATE_CAPABILITY_REF,
      detail: { zh: words("zh"), en: words("en"), ja: words("ja") },
      title: null,
      preview: null,
      undo: "program",
      createdAt: at,
      state: "started",
      basis: "approved",
      basisRef: approvalId,
      holdUntil: null,
    });
    await ledger.settle({
      ...scope,
      runId: proposal.runId,
      toolCallId: proposal.toolCallId,
      state: "done",
      errorCode: null,
      at,
    });
  };
  const proposals = new ProductionSoulProposals({
    book,
    store,
    threads,
    payloads,
    protector,
    clock,
    factory,
    approvals: input.authorization,
    ownerScope: input.ownerScope,
    row: rowFor(registry, SOUL_PROPOSE_CAPABILITY_REF),
    rules: {
      read: (number) => memory.ruleText(number),
      withdraw: async (number, runId) => {
        try {
          await memory.forget({
            runId,
            number,
            threadId: null,
            quote: ACCEPT_BUTTON,
            ownerChose: true,
          });
        } catch (error) {
          if (!(error instanceof MemoryWriteError) || error.code !== "MEMORY_WRITE_NOT_FOUND")
            input.onFailure("rules", error);
        }
      },
    },
    record,
    report: (accepted) => reports.accepted(accepted),
  });
  const onChanged = async () => {
    try {
      await proposals.soulChanged();
    } catch (error) {
      input.onFailure("proposal", error);
    }
  };
  const writer = new ProductionSoulWriter({
    book,
    threads,
    clock,
    ...(input.standingRequest ? { standingRequest: input.standingRequest } : {}),
    movedRules: (version) => proposals.movedRules(version),
    bringBackRules: async (numbers, undoId) => {
      for (const number of numbers) {
        const plan = await memory.planUndoForget(number);
        if (typeof plan === "object") await plan.apply(undoId);
      }
    },
    onChanged,
  });
  return {
    book,
    writer,
    proposals,
    reports,
    control: new ProductionSoulControl({ book, writer, proposals, clock, onChanged }),
    start: () => {
      void (async () => {
        await proposals.catchUp();
        await reports.tellNews(proposals);
      })().catch((error: unknown) => input.onFailure("start", error));
    },
  };
}
