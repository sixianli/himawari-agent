import {
  closestThinkingLevel,
  defaultThinkingLevel,
  type ModelUnavailability,
  type OwnerPreferencesStorePort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import type {
  DeviceChatModel,
  DeviceChatModelPort,
  DeviceChatModels,
  DeviceModelJobs,
} from "@himawari-agent/platform-node";
import type { MainModelState } from "./main-model.js";
import type { ModelJobState } from "./model-jobs.js";
import { automaticLevelCanRise } from "./production-message-effort.js";

export interface DeviceChatCatalogEntry {
  readonly ref: string;
  readonly name: string;
  readonly provider: string;
  readonly thinkingLevels: readonly string[];
  readonly raisableThinkingLevels: readonly string[];
  readonly images?: boolean;
  readonly automatic?: boolean;
  readonly price?: { readonly input: number; readonly output: number };
  readonly priceTier?: "low" | "mid" | "high";
}

export interface DeviceChatModelAvailability {
  list(): readonly ModelUnavailability[];
  recheck(modelRefs?: readonly string[]): Promise<void>;
}

export interface DeviceChatModelJobs {
  readonly hardMessagesJudged: boolean;
  main(): Promise<MainModelState>;
  overview(mainModelRef: string): Promise<readonly ModelJobState[]>;
}

export const MODEL_RECHECK_WAIT_MS = 8_000;
export const MODEL_CATALOG_WAIT_MS = 2_000;

export interface DeviceChatCatalog {
  entries(): readonly DeviceChatCatalogEntry[];
  refresh?(): Promise<void>;
}

const within = async (work: Promise<void>, waitMs: number): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
};

export function deviceChatModels(input: {
  readonly catalog: DeviceChatCatalog | undefined;
  readonly configuration: Pick<ProductConfiguration, "modelDescriptors" | "ownerId" | "agentId">;
  readonly preferences: OwnerPreferencesStorePort;
  readonly availability?: DeviceChatModelAvailability;
  readonly modelJobs?: DeviceChatModelJobs;
  readonly recheckWaitMs?: number;
  readonly catalogWaitMs?: number;
}): DeviceChatModelPort | undefined {
  const { configuration } = input;
  const offered = (): { options: DeviceChatModel[]; defaultRef: string } | undefined => {
    const primary = configuration.modelDescriptors.find(({ role }) => role === "primary");
    if (!primary) return undefined;
    const options: DeviceChatModel[] = (input.catalog?.entries() ?? [])
      .filter((entry) =>
        configuration.modelDescriptors.some(
          (descriptor) => descriptor.ref === entry.ref && descriptor.role !== "embedding",
        ),
      )
      .map((entry) => ({
        ref: entry.ref,
        name: entry.name,
        provider: entry.provider,
        thinkingLevels: [...entry.thinkingLevels],
        ...(entry.automatic ? { automatic: true } : {}),
        ...(entry.price ? { price: { input: entry.price.input, output: entry.price.output } } : {}),
        ...(entry.priceTier ? { priceTier: entry.priceTier } : {}),
      }));
    const first = options[0];
    if (first === undefined) return undefined;
    return {
      options,
      defaultRef: options.some((option) => option.ref === primary.ref) ? primary.ref : first.ref,
    };
  };
  if (offered() === undefined) return undefined;
  const list = (): DeviceChatModels => {
    const { options, defaultRef } = offered() ?? { options: [], defaultRef: "" };
    const refused = new Map(
      (input.availability?.list() ?? []).map((entry) => [entry.modelRef, entry]),
    );
    return Object.freeze({
      defaultRef,
      options: Object.freeze(
        options.map((option) => {
          const entry = refused.get(option.ref);
          return entry
            ? Object.freeze({
                ...option,
                unavailable: Object.freeze({
                  provider: entry.provider,
                  reason: entry.reason,
                  httpStatus: entry.httpStatus,
                  detail: entry.detail,
                  foundAt: entry.foundAt,
                  checkedAt: entry.checkedAt,
                }),
              })
            : option;
        }),
      ),
    });
  };
  const waitMs = input.recheckWaitMs ?? MODEL_RECHECK_WAIT_MS;
  const rereadCatalog = async (longestMs: number) => {
    const refreshCatalog = input.catalog?.refresh;
    if (refreshCatalog) await within(refreshCatalog.call(input.catalog), longestMs);
  };
  const afterRecheck = async (modelRefs?: readonly string[]) => {
    if (input.availability) await within(input.availability.recheck(modelRefs), waitMs);
    return list();
  };
  const { modelJobs } = input;
  const nameOf = (modelRef: string, answeredBy: string | null): string | null => {
    const entry = (input.catalog?.entries() ?? []).find(({ ref }) => ref === modelRef);
    if (entry && !entry.automatic) return entry.name;
    const answering = configuration.modelDescriptors.find(({ model }) => model === answeredBy);
    return answering ? nameOf(answering.ref, null) : null;
  };
  const defaultLevelOf = (modelRef: string): string | null =>
    defaultThinkingLevel(
      (input.catalog?.entries() ?? []).find(({ ref }) => ref === modelRef)?.thinkingLevels ?? [],
    ) ?? null;
  const jobs =
    modelJobs &&
    (async (): Promise<DeviceModelJobs> => {
      const main = await modelJobs.main();
      return Object.freeze({
        automatic: Object.freeze({
          name: nameOf(main.modelRef, main.answeredBy),
          thinkingLevel: main.thinkingLevel ?? defaultLevelOf(main.modelRef),
          hardMessagesThinkMore:
            modelJobs.hardMessagesJudged &&
            automaticLevelCanRise(input.catalog?.entries() ?? [], main),
          since: main.since,
          examined: main.examined,
        }),
        jobs: (await modelJobs.overview(main.modelRef)).map(({ job, modelRef, exam }) =>
          Object.freeze({
            job,
            name: exam ? nameOf(modelRef, null) : null,
            exam: exam && {
              ...exam,
              standings: exam.standings.map(({ modelRef: ref, passed, medianMs }) => ({
                name: nameOf(ref, null) ?? ref,
                passed,
                medianMs,
              })),
            },
          }),
        ),
      });
    });
  return {
    current: async () => {
      await rereadCatalog(input.catalogWaitMs ?? MODEL_CATALOG_WAIT_MS);
      return list();
    },
    ...(jobs ? { jobs } : {}),
    refresh: async () => {
      await rereadCatalog(waitMs);
      return afterRecheck();
    },
    recheck: (modelRef) =>
      offered()?.options.some((option) => option.ref === modelRef)
        ? afterRecheck([modelRef])
        : Promise.resolve(list()),
    ownerChoice: async (scope) => {
      if (scope.ownerId !== configuration.ownerId || scope.agentId !== configuration.agentId)
        return null;
      const saved = await input.preferences.read({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
      });
      const models = offered();
      const wantedRef = saved.modelRef ?? (saved.thinkingLevel ? models?.defaultRef : undefined);
      const model = models?.options.find((option) => option.ref === wantedRef);
      if (!model) return null;
      return {
        modelRef: model.ref,
        thinkingLevel: saved.thinkingLevel
          ? (closestThinkingLevel(model.thinkingLevels, saved.thinkingLevel) ?? null)
          : null,
      };
    },
  };
}
