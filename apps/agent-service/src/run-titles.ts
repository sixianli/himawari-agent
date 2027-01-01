import type {
  AuthorityLeaseId,
  ModelBudgetPort,
  ModelInvocationAdmissionResolver,
} from "@himawari-agent/application";
import { memoryModelErrorCode } from "./memory-model-call.js";
import { ProductionFileLabels } from "./production-file-labels.js";
import {
  DEFAULT_MEMORY_BACKGROUND_SETTINGS,
  type MemoryWorkRequest,
  ProductionMemoryBackground,
} from "./production-memory-background.js";
import { backgroundModelAdmission } from "./production-memory-batch-admission.js";
import { ProductionRoundTitles } from "./production-round-titles.js";
import type { StepResultCall } from "./production-step-results.js";
import { ProductionThreadTitles } from "./production-thread-titles.js";
import type { RunContext } from "./run-context.js";

export interface TitlesNeeds {
  readonly memoryBudget: ModelBudgetPort;
  readonly claimant: () => AuthorityLeaseId;
  readonly memoryBackgroundContext: (
    latest: MemoryWorkRequest | undefined,
  ) => Promise<MemoryWorkRequest | undefined>;
  readonly admission: ModelInvocationAdmissionResolver;
}

export function createTitles(
  running: RunContext,
  { memoryBudget, claimant, memoryBackgroundContext, admission }: TitlesNeeds,
) {
  const { options, repository, payloads, protector, clock, authority, ownerId, agentId } = running;
  const generateTitle = options.generateTitle;
  const generateFileLabels = options.generateFileLabels;
  const roundTitleBackground = generateTitle
    ? new ProductionMemoryBackground<"round-titles" | "file-labels">({
        work: [
          new ProductionRoundTitles({
            threads: repository.threadRepository(),
            rounds: repository.subthreads(),
            payloads,
            protector,
            clock,
            assertActive: () => authority.assertActive(),
            externalTag: () => options.egress.externalTag(),
            generate: (request, prompt, call) =>
              generateTitle(
                {
                  ...request,
                  runId: `round-title:${call.roundRunId}` as MemoryWorkRequest["runId"],
                },
                prompt,
                backgroundModelAdmission(
                  {
                    ownerId,
                    agentId,
                    budget: memoryBudget,
                    assertActive: () => authority.assertActive(),
                    now: () => clock.now(),
                  },
                  { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
                  `round-titles:${call.threadId}`,
                  "ROUND_TITLE_MODEL_CALLS_EXHAUSTED",
                ),
              ),
          }),
          ...(generateFileLabels
            ? [
                new ProductionFileLabels({
                  labels: repository.fileLabels(),
                  payloads,
                  protector,
                  clock,
                  assertActive: () => authority.assertActive(),
                  externalTag: () => options.egress.externalTag(),
                  generate: (request, prompt, call) =>
                    generateFileLabels(
                      {
                        ...request,
                        threadId: call.threadId as MemoryWorkRequest["threadId"],
                        runId: `file-labels:${call.runId}` as MemoryWorkRequest["runId"],
                      },
                      prompt,
                      backgroundModelAdmission(
                        {
                          ownerId,
                          agentId,
                          budget: memoryBudget,
                          assertActive: () => authority.assertActive(),
                          now: () => clock.now(),
                        },
                        { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
                        `round-titles:${call.threadId}`,
                        "FILE_LABEL_MODEL_CALLS_EXHAUSTED",
                      ),
                      call.files,
                    ),
                }),
              ]
            : []),
        ],
        settings: () => DEFAULT_MEMORY_BACKGROUND_SETTINGS,
        clock,
        paused: async () => false,
        context: (latest) => memoryBackgroundContext(latest),
        onFailure: (_name, error) => options.onTitleFailure?.(error),
        ...(options.modelOutage ? { model: options.modelOutage } : {}),
        describeFailure: (error) => ({ code: memoryModelErrorCode(error), charged: true }),
      })
    : undefined;
  const { generateStepResults } = options;
  const writeStepResults = generateStepResults
    ? async (prompt: string, call: StepResultCall): Promise<string> => {
        const context = await memoryBackgroundContext(undefined);
        if (!context) throw new Error("STEP_RESULTS_MODEL_UNAVAILABLE");
        return generateStepResults(
          {
            ...context,
            threadId: call.threadId as MemoryWorkRequest["threadId"],
            runId: `step-results:${call.runId}` as MemoryWorkRequest["runId"],
          },
          prompt,
          backgroundModelAdmission(
            {
              ownerId,
              agentId,
              budget: memoryBudget,
              assertActive: () => authority.assertActive(),
              now: () => clock.now(),
            },
            { kind: "round-titles", threadId: call.threadId, claimedBy: claimant() },
            `round-titles:${call.threadId}`,
            "STEP_RESULT_MODEL_CALLS_EXHAUSTED",
          ),
          call,
        );
      }
    : undefined;
  const { generateAppToolWords } = options;
  const writeAppToolWords = generateAppToolWords
    ? async (prompt: string, key: string): Promise<string> => {
        const context = await memoryBackgroundContext(undefined);
        const main = await repository.threadRepository().readMain(ownerId, agentId);
        if (!context || !main) throw new Error("APP_TOOL_WORDS_MODEL_UNAVAILABLE");
        return generateAppToolWords(
          { ...context, runId: key as MemoryWorkRequest["runId"] },
          prompt,
          backgroundModelAdmission(
            {
              ownerId,
              agentId,
              budget: memoryBudget,
              assertActive: () => authority.assertActive(),
              now: () => clock.now(),
            },
            { kind: "round-titles", threadId: main, claimedBy: claimant() },
            `round-titles:${main}`,
            "APP_TOOL_WORDS_MODEL_CALLS_EXHAUSTED",
          ),
        );
      }
    : undefined;
  const titles = options.generateTitle
    ? new ProductionThreadTitles({
        threads: repository.threadRepository(),
        payloads,
        protector,
        clock,
        authority: () => authority.authorityFence(),
        assertActive: () => authority.assertActive(),
        externalTag: () => options.egress.externalTag(),
        generate: async (request, prompt, onAdmitted) => {
          const gate = await admission(request);
          if (!gate || !options.generateTitle)
            throw new Error("THREAD_TITLE_ADMISSION_UNAVAILABLE");
          return options.generateTitle(request, prompt, {
            context: gate.context,
            begin: async (input) => {
              const result = await gate.begin({ ...input, budgetAccount: "thread-title" });
              if (result.disposition !== "fresh") return result;
              const { permit } = result;
              return {
                ...result,
                permit: {
                  assertActive: () => permit.assertActive(),
                  releaseReserved: () => permit.releaseReserved(),
                  settle: (usage) => permit.settle(usage),
                  settleRejected: (rejection) => permit.settleRejected(rejection),
                  markUnknown: (reason) => permit.markUnknown(reason),
                  markStarted: async () => {
                    await permit.markStarted();
                    onAdmitted();
                  },
                },
              };
            },
          });
        },
        onFailure: (error) => options.onTitleFailure?.(error),
        mainRounds: { wake: (request) => roundTitleBackground?.wake(request) },
      })
    : undefined;
  return { titles, roundTitleBackground, writeStepResults, writeAppToolWords };
}
