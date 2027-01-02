import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ClockPort, IdGeneratorPort, ProductConfiguration } from "@himawari-agent/application";
import {
  assertProductionSecretSource,
  EnvelopePayloadProtector,
  MacOsKeychainProviderSecretSource,
  MacOsKeychainSecretSource,
  portErrorSite,
  SystemdCredentialSecretSource,
  SystemdProviderSecretSource,
} from "@himawari-agent/platform-node";
import { getPiModelPresentation, type PiModelBindingPort } from "@himawari-agent/runtime-pi";
import type { ProductionGenerationDescriptor } from "./production-model-composition.js";
import { type ConnectedModelExpansion, priceTiers } from "./production-model-connections.js";
import type { ModelCatalogEntry } from "./tenant-runtime-parts.js";

export const AGENT_SERVICE_ERROR_CODES = Object.freeze({
  AUTHORITY_INACTIVE: "AGENT_AUTHORITY_INACTIVE",
  AUTHORITY_MISMATCH: "AGENT_AUTHORITY_MISMATCH",
  RUNTIME_FAILED: "AGENT_RUNTIME_FAILED",
  MODEL_PATH_UNSUPPORTED: "AGENT_MODEL_PATH_UNSUPPORTED",
  PAYLOAD_KEY_REFERENCE_INVALID: "AGENT_PAYLOAD_KEY_REFERENCE_INVALID",
} as const);

export function isDeterministicOnly(configuration: ProductConfiguration): boolean {
  return configuration.modelDescriptors
    .filter(({ role }) => role !== "embedding")
    .every(({ provider }) => provider === "deterministic");
}

export function siteField(error: unknown): { readonly site?: string } {
  const site = portErrorSite(error);
  return site === undefined ? {} : { site };
}

export function productionClock(): ClockPort {
  return Object.freeze({ now: () => new Date().toISOString() });
}

export function hostModelSources(configuration: ProductConfiguration) {
  if (process.platform === "darwin") {
    return Object.freeze({
      provider: new MacOsKeychainProviderSecretSource({
        servicePrefix: "himawari-provider",
        account: "himawari-agent",
      }),
      keys: new MacOsKeychainSecretSource({
        servicePrefix: "himawari-payload",
        account: "himawari-agent",
      }),
    });
  }
  const directory = path.join(configuration.stateRoot, "secrets");
  return Object.freeze({
    provider: new SystemdProviderSecretSource(directory),
    keys: new SystemdCredentialSecretSource(directory),
  });
}

export function requireValue<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("PROACTIVE_CONFIGURATION_INCOMPLETE");
  return value;
}

export async function modelCatalogFor(
  models: PiModelBindingPort,
  generation: readonly ProductionGenerationDescriptor[],
  expansion: ConnectedModelExpansion,
): Promise<ModelCatalogEntry[]> {
  const tiers = priceTiers(expansion.prices);
  return Promise.all(
    generation
      .filter((descriptor) => descriptor.api === "openai-completions")
      .map(async (descriptor) => {
        const price = expansion.prices.get(descriptor.ref);
        const tier = tiers.get(descriptor.ref);
        return {
          ...getPiModelPresentation(await models.resolve(descriptor.ref)),
          ...(expansion.automaticRefs.has(descriptor.ref) ? { automatic: true as const } : {}),
          ...(price && tier ? { price, priceTier: tier } : {}),
        };
      }),
  );
}

export function productionIds(): IdGeneratorPort {
  return Object.freeze({
    next: (namespace: string) => `${namespace}:${randomUUID()}`,
  });
}

export function configuredPayloadProtector(
  configuration: ProductConfiguration,
  sources = hostModelSources(configuration),
): EnvelopePayloadProtector {
  const payloadKeys = configuration.secretReferences.filter(
    ({ purpose }) => purpose === "payload-encryption",
  );
  if (payloadKeys.length !== 1 || !payloadKeys[0]) {
    throw new Error(AGENT_SERVICE_ERROR_CODES.PAYLOAD_KEY_REFERENCE_INVALID);
  }
  const payloadKey = payloadKeys[0];
  assertProductionSecretSource(sources.keys);
  return new EnvelopePayloadProtector({
    keys: sources.keys,
    activeKey: {
      keyRef: payloadKey.ref,
      kekVersion: payloadKey.version,
      dekVersion: "dek-v1",
    },
  });
}
