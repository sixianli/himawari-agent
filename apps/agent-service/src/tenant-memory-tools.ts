import {
  type AuthorityFence,
  type DurableMemoryService,
  type JudgmentPort,
  memoryEvidenceConfirmer,
  type PayloadRef,
  type ProductAuthorityFence,
  type RuntimeToolInvocation,
  standingRequestConfirmer,
  storedClassification,
} from "@himawari-agent/application";
import type { HybridMemoryProvider } from "@himawari-agent/memory-engine";
import { writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { ContextExternalContent } from "./context-external-content.js";
import { outsideOriginReader } from "./memory-outside-origins.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionMemoryComposition } from "./production-memory-composition.js";
import { ProductionMemoryFileImport } from "./production-memory-file-import.js";
import { ProductionMemoryOpen } from "./production-memory-open.js";
import { ProductionMemoryRecall } from "./production-memory-recall.js";
import {
  DEFAULT_MEMORY_WRITE_CHARACTERS,
  DEFAULT_MEMORY_WRITES_PER_RUN,
  ProductionMemoryWriter,
  ProductionMemoryWriteTools,
} from "./production-memory-write.js";
import { ProductionQuietHours } from "./production-quiet-hours.js";
import { ProductionReminderTools, ProductionReminderWriter } from "./production-reminder-writer.js";
import { createProductionSkills } from "./production-skill-composition.js";
import { productionToolActionRegistry } from "./production-tool-actions.js";
import { builtPart, type TenantContext } from "./tenant-runtime-parts.js";
import { requireValue } from "./tenant-runtime-support.js";

export interface MemoryToolsNeeds {
  readonly toolPageCharacters: number;
  readonly projection: HybridMemoryProvider;
  readonly memoryComposition: ProductionMemoryComposition;
  readonly recallEmbedWithin: <T>(
    invocation: RuntimeToolInvocation,
    slot: string,
    operation: () => Promise<T>,
  ) => Promise<T>;
  readonly durableMemory: DurableMemoryService;
  readonly judge: JudgmentPort | undefined;
  readonly computer: ProductionComputerTools | undefined;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
}

export function startMemoryTools(
  tenant: TenantContext,
  {
    toolPageCharacters,
    projection,
    memoryComposition,
    recallEmbedWithin,
    durableMemory,
    judge,
    computer,
    invocationAuthority,
  }: MemoryToolsNeeds,
) {
  const {
    payloads,
    protector,
    configuration,
    repository,
    clock,
    parts,
    ownerTimeZone,
    errorOutput,
  } = tenant;
  const readMemoryPayloadText = async (ref: PayloadRef) => {
    const payload = await payloads.get(ref);
    if (!payload || payload.contentType !== "text/plain") return undefined;
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          payload,
        }),
      ),
      dataClassification: storedClassification(payload.dataClassification),
    };
  };
  const readMemoryText = async (ref: PayloadRef) => (await readMemoryPayloadText(ref))?.text;
  const memoryOpen = new ProductionMemoryOpen({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    state: repository.productMemoryState(),
    readText: (ref) => readMemoryPayloadText(ref),
    pageCharacters: toolPageCharacters,
    now: () => clock.now(),
  });
  const memoryRecall = new ProductionMemoryRecall({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    provider: { search: (input) => projection.search(input) },
    dedupeSameSource: memoryComposition.dedupeSameSource,
    state: repository.productMemoryState(),
    episodes: {
      search: (input) =>
        parts.runMemoryEpisodes ? parts.runMemoryEpisodes.search(input) : Promise.resolve([]),
    },
    readText: (record) => readMemoryText(record.contentRef),
    embedWithin: recallEmbedWithin,
    now: () => clock.now(),
    timeZone: ownerTimeZone,
  });
  const reminderWriter = new ProductionReminderWriter({
    configuration,
    memory: durableMemory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    reminders: repository.memoryReminders(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
  });
  const reminderTools = new ProductionReminderTools({
    writer: reminderWriter,
    timeZone: ownerTimeZone,
    runSources: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
  });
  const memoryWriteSettings = configuration.memory.write;
  const memoryWriteLimits = {
    maximumCharacters: memoryWriteSettings?.maximumCharacters ?? DEFAULT_MEMORY_WRITE_CHARACTERS,
    maximumWritesPerRun: memoryWriteSettings?.maximumWritesPerRun ?? DEFAULT_MEMORY_WRITES_PER_RUN,
  };
  const standingRequest = standingRequestConfirmer(judge);
  const memoryEvidence = memoryEvidenceConfirmer(judge);
  const memoryWriter = new ProductionMemoryWriter({
    configuration,
    memory: durableMemory,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    timeZone: ownerTimeZone,
    limits: memoryWriteLimits,
    ledger: repository.decisionLedger(),
    ...(standingRequest ? { standingRequest } : {}),
    ...(memoryEvidence ? { evidence: memoryEvidence } : {}),
  });
  const memoryFileImport = new ProductionMemoryFileImport({
    configuration,
    writer: memoryWriter,
    classifier: () => parts.memoryClassifier,
    comparer: () => parts.memoryImportDuplicates,
    state: repository.productMemoryState(),
    book: repository.memoryBook(),
    memory: durableMemory,
    unitOfWork: repository.unitOfWork(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    ...(computer?.files
      ? {
          computerFiles: (deadlineAt: string) =>
            requireValue(computer.files).reader(configuration.ownerId, deadlineAt),
        }
      : {}),
  });
  const memoryWrite = {
    limits: memoryWriteLimits,
    tools: new ProductionMemoryWriteTools({
      writer: memoryWriter,
      files: memoryFileImport,
      ownerChose: (invocation, tool) =>
        builtPart(parts, "messageOptions").ownerChose(invocation, tool),
      outsideOrigin: outsideOriginReader(productionToolActionRegistry()),
      onAudit: (record) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "memory-write.audit",
          action: record.action,
          outcome: record.outcome,
          code: record.code ?? "none",
          runId: record.runId,
        }),
    }),
  };
  const skills = createProductionSkills({
    configuration,
    repository,
    threads: repository.threadRepository(),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    computer,
    trials: {
      skillIn: async (runId) => parts.trials?.skillIn(runId),
      noteSkillRead: async (runId) => parts.trials?.noteSkillRead(runId),
    },
    skillTrials: {
      open: async (input) => {
        if (!parts.skillTrials) throw new Error("SKILL_TRIALS_UNAVAILABLE");
        return parts.skillTrials.trials.open(input);
      },
      kept: async (trial) => parts.skillTrials?.trials.kept(trial),
      shown: async (version) => (await parts.skillTrials?.trials.shown(version)) ?? null,
      made: async (version) => (await parts.skillTrials?.trials.made(version)) ?? [],
    },
    diagnostic: (event) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
  });
  const quietHours = new ProductionQuietHours({
    configuration,
    rules: repository.ownerRules(),
    clock: { now: () => clock.now() },
  });
  const perceptionScope = {
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
  };
  const externalContent = new ContextExternalContent({
    configuration,
    state: repository,
    source: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
    authority: () => invocationAuthority().lease,
    clock,
  });
  const toolActions = productionToolActionRegistry();
  return {
    toolActions,
    externalContent,
    memoryWriter,
    standingRequest,
    perceptionScope,
    skills,
    quietHours,
    reminderWriter,
    memoryRecall,
    memoryOpen,
    reminderTools,
    memoryWrite,
    memoryFileImport,
  };
}
