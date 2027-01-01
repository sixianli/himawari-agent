import path from "node:path";
import {
  type ClockPort,
  type ModelInvocationAdmissionResolver,
  type OwnerTimeZoneBook,
  type ProductConfiguration,
  type RunExecutionLeaseClaim,
  usualThinkingLevel,
} from "@himawari-agent/application";
import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  type MacOsKeychainProviderSecretSource,
  type MacOsKeychainSecretSource,
  type SystemdCredentialSecretSource,
  type SystemdProviderSecretSource,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { ModelResponse } from "@himawari-agent/runtime-pi";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { readModelExams } from "./developer-screens/eval-rounds.js";
import { examCandidates, readEarlierCandidates, writeExamCandidates } from "./exam-candidates.js";
import { MainModel } from "./main-model.js";
import { ModelAvailability } from "./model-availability.js";
import { ModelJobLog } from "./model-job-log.js";
import { ModelJobs } from "./model-jobs.js";
import { readMonthEndSpend, readSpendOutsideProjects } from "./month-end-spend.js";
import { PlanProviders } from "./plan-providers.js";
import { ModelAllowance } from "./production-model-allowance.js";
import type { ProductionModelCatalog } from "./production-model-catalog.js";
import { readPlanUsage } from "./production-model-connections.js";
import type { TenantParts } from "./tenant-runtime-parts.js";

export interface ModelChoiceNeeds {
  readonly configuration: ProductConfiguration;
  readonly sources:
    | Readonly<{ provider: MacOsKeychainProviderSecretSource; keys: MacOsKeychainSecretSource }>
    | Readonly<{ provider: SystemdProviderSecretSource; keys: SystemdCredentialSecretSource }>;
  readonly clock: ClockPort;
  readonly errorOutput: NodeJS.WritableStream;
  readonly modelCatalog: ProductionModelCatalog;
  readonly repository: SqliteProductStateRepository;
  readonly parts: TenantParts;
  readonly ownerTimeZone: OwnerTimeZoneBook;
  readonly currentRunExecutionLease: (
    runId: Parameters<ModelInvocationAdmissionResolver>[0]["runId"],
  ) => Promise<RunExecutionLeaseClaim>;
}

export async function startModelChoice({
  configuration,
  sources,
  clock,
  errorOutput,
  modelCatalog,
  repository,
  parts,
  ownerTimeZone,
  currentRunExecutionLease,
}: ModelChoiceNeeds) {
  const keptPlanUsage = () =>
    readPlanUsage(configuration, {
      kept: true,
      resolveSecret: (secretRef, secretVersion) =>
        sources.provider.resolve(secretRef, secretVersion),
    });
  const planProviders = new PlanProviders({
    usage: keptPlanUsage,
    now: () => clock.now(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "plan_providers.unread",
        code: stableErrorCode(error),
      }),
  });
  const coveredByPlan = ({ ref }: { readonly ref: string }) =>
    planProviders.covers(modelCatalog.current.owners.get(ref) ?? null);
  const availability = new ModelAvailability({
    coveredByPlan: (provider) => planProviders.covers(provider),
    connection:
      configuration.modelDescriptors.find(({ role }) => role === "primary")?.provider ?? "",
    scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
    store: repository.modelAvailability(),
    catalog: () =>
      configuration.modelDescriptors.flatMap((descriptor) =>
        descriptor.role === "embedding"
          ? []
          : [
              {
                ref: descriptor.ref,
                provider: modelCatalog.current.owners.get(descriptor.ref) ?? null,
              },
            ],
      ),
    probe: async (modelRef) => {
      await parts.modelComposition?.composition.checkModel(modelRef);
    },
    now: () => clock.now(),
    redact: (text) => redactMachineSecrets(text),
    onChanged: () => void parts.modelRoute?.refresh(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model_availability.failed",
        code: stableErrorCode(error),
      }),
  });
  await availability.load();
  const modelJobsFailed = (error: unknown) =>
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "model_jobs.failed",
      code: stableErrorCode(error),
    });
  const conversationModels = () =>
    configuration.modelDescriptors.filter((descriptor) => descriptor.role === "primary");
  const examinable = ({ ref, model }: { readonly ref: string; readonly model: string }) => ({
    ref,
    model,
    usable: availability.unavailable(ref) === undefined,
  });
  const examined = {
    log: new ModelJobLog({
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      events: repository.modelJobEvents(),
      now: () => clock.now(),
      onFailure: modelJobsFailed,
    }),
    rounds: () => readModelExams(path.join(configuration.stateRoot, "evals", "rounds.jsonl")),
    catalog: () =>
      conversationModels()
        .filter(coveredByPlan)
        .map((descriptor) => ({
          ...examinable(descriptor),
          usesTools: true,
          contextTokens: descriptor.contextWindow,
          thinkingLevels: descriptor.thinkingLevels ?? [],
        })),
    onFailure: modelJobsFailed,
  };
  const automaticModelRef =
    configuration.modelDescriptors.find(({ role }) => role === "primary")?.ref ?? "";
  const monthEndSpend = () =>
    readMonthEndSpend({
      metrics: repository.developerMetrics(),
      configuration,
      now: Date.parse(clock.now()),
      timeZone: ownerTimeZone.current(),
    });
  const usualLevel = async (modelRef: string) => {
    const saved = await repository
      .ownerPreferences()
      .read({ ownerId: configuration.ownerId, agentId: configuration.agentId });
    const main = await mainModel.current();
    const levels = conversationModels().find(({ ref }) => ref === modelRef)?.thinkingLevels ?? [];
    return (
      usualThinkingLevel(levels, {
        byOwner: saved.thinkingLevel,
        byExam: main.modelRef === modelRef ? main.thinkingLevel : undefined,
      }) ?? null
    );
  };
  const mainModel = new MainModel({
    ...examined,
    automaticRef: () => automaticModelRef,
    spend: monthEndSpend,
    historyStillCached: async () => (await parts.runs?.cacheKeepalive.historyStillCached()) ?? true,
  });
  const modelJobs = new ModelJobs({ ...examined, usualLevel });
  const considerModels = async () => {
    await planProviders.refresh();
    await mainModel.consider();
    try {
      const evals = path.join(configuration.stateRoot, "evals");
      await writeExamCandidates(
        evals,
        examCandidates({
          now: clock.now(),
          main: await mainModel.state(),
          picked: await repository
            .ownerPreferences()
            .read({ ownerId: configuration.ownerId, agentId: configuration.agentId }),
          automaticRef: automaticModelRef,
          earlier: await readEarlierCandidates(evals),
          models: conversationModels()
            .filter(coveredByPlan)
            .map((descriptor) => ({
              ...examinable(descriptor),
              cost: descriptor.cost,
              thinkingLevels: descriptor.thinkingLevels ?? [],
              contextWindow: descriptor.contextWindow,
              maxTokens: descriptor.maxTokens,
              messagesEndpoint: descriptor.nativeApi === "anthropic-messages",
            })),
          spend: await monthEndSpend(),
        }),
      );
    } catch (error) {
      modelJobsFailed(error);
    }
  };
  void considerModels();
  const observeModelResponse = (response: ModelResponse) => {
    void availability.observe(response);
    mainModel.answered(response.modelRef, response.model);
  };
  const modelAllowance = new ModelAllowance({
    quotas: keptPlanUsage,
    elsewhere: (since, until) =>
      readSpendOutsideProjects({
        metrics: repository.developerMetrics(),
        configuration,
        since,
        until,
      }),
    now: () => clock.now(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model_allowance.unread",
        code: stableErrorCode(error),
      }),
  });
  const modelAdmission: ModelInvocationAdmissionResolver = async (scope) => {
    if (scope.ownerId !== configuration.ownerId || scope.agentId !== configuration.agentId)
      return undefined;
    try {
      return parts.runs?.admission({
        ...scope,
        executionLease: await currentRunExecutionLease(scope.runId),
      });
    } catch {
      return undefined;
    }
  };
  return {
    modelAdmission,
    observeModelResponse,
    planProviders,
    availability,
    automaticModelRef,
    mainModel,
    modelAllowance,
    conversationModels,
    modelJobs,
    considerModels,
  };
}
