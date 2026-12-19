import type {
  ModelUnavailability,
  OwnerPreferencesStorePort,
  ProductConfiguration,
} from "@himawari-agent/application";
import type {
  DeviceChatModel,
  DeviceChatModelPort,
  DeviceChatModels,
} from "@himawari-agent/platform-node";

export interface DeviceChatCatalogEntry {
  readonly ref: string;
  readonly name: string;
  readonly provider: string;
  readonly thinkingLevels: readonly string[];
  readonly automatic?: boolean;
  readonly price?: { readonly input: number; readonly output: number };
  readonly priceTier?: "low" | "mid" | "high";
}

export interface DeviceChatModelAvailability {
  list(): readonly ModelUnavailability[];
  recheck(modelRefs?: readonly string[]): Promise<void>;
}

export const MODEL_RECHECK_WAIT_MS = 8_000;

export function defaultThinkingLevel(levels: readonly string[]): string | undefined {
  return (
    ["medium", "low"].find((level) => levels.includes(level)) ??
    levels.find((level) => level !== "off") ??
    levels[0]
  );
}

export function deviceChatModels(input: {
  readonly catalog: readonly DeviceChatCatalogEntry[] | undefined;
  readonly configuration: Pick<ProductConfiguration, "modelDescriptors" | "ownerId" | "agentId">;
  readonly preferences: OwnerPreferencesStorePort;
  readonly availability?: DeviceChatModelAvailability;
  readonly recheckWaitMs?: number;
}): DeviceChatModelPort | undefined {
  const { configuration } = input;
  const primary = configuration.modelDescriptors.find(({ role }) => role === "primary");
  if (!primary) return undefined;
  const options: DeviceChatModel[] = (input.catalog ?? [])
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
  if (options.length === 0) return undefined;
  const defaultRef = options.some((option) => option.ref === primary.ref)
    ? primary.ref
    : (options[0] as DeviceChatModel).ref;
  const list = (): DeviceChatModels => {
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
  const afterRecheck = async (modelRefs?: readonly string[]) => {
    const availability = input.availability;
    if (availability) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        availability.recheck(modelRefs),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitMs);
          timer.unref?.();
        }),
      ]).finally(() => clearTimeout(timer));
    }
    return list();
  };
  return {
    list,
    refresh: () => afterRecheck(),
    recheck: (modelRef) =>
      options.some((option) => option.ref === modelRef)
        ? afterRecheck([modelRef])
        : Promise.resolve(list()),
    ownerChoice: async (scope) => {
      if (scope.ownerId !== configuration.ownerId || scope.agentId !== configuration.agentId)
        return null;
      const saved = await input.preferences.read({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
      });
      const model = options.find((option) => option.ref === saved.modelRef);
      if (!model) return null;
      const thinkingLevel =
        saved.thinkingLevel && model.thinkingLevels.includes(saved.thinkingLevel)
          ? saved.thinkingLevel
          : defaultThinkingLevel(model.thinkingLevels);
      return thinkingLevel ? { modelRef: model.ref, thinkingLevel } : null;
    },
  };
}
