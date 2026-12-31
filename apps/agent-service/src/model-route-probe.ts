import {
  type ConfiguredCompletionsGenerationModelDescriptor,
  DEFAULT_MODEL_GATEWAY,
  type ProductConfiguration,
} from "@himawari-agent/application";
import { modelGateway } from "@himawari-agent/runtime-pi";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

export interface ModelRouteHealth {
  readonly name: "model-provider";
  readonly required: false;
  readonly status: "healthy" | "unavailable";
  readonly reasonCode: string | null;
  readonly since?: string | null;
  readonly alertedAt?: string | null;
}

export interface ModelRouteProbeOptions {
  readonly configuration: ProductConfiguration;
  readonly resolveSecret: (secretRef: string, secretVersion: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const healthy: ModelRouteHealth = Object.freeze({
  name: "model-provider",
  required: false,
  status: "healthy",
  reasonCode: null,
});

const unavailable = (reasonCode: string): ModelRouteHealth =>
  Object.freeze({ name: "model-provider", required: false, status: "unavailable", reasonCode });

export async function probeModelRoute(options: ModelRouteProbeOptions): Promise<ModelRouteHealth> {
  const primary = options.configuration.modelDescriptors.find(
    (descriptor): descriptor is ConfiguredCompletionsGenerationModelDescriptor =>
      descriptor.role === "primary" && descriptor.api === "openai-completions",
  );
  if (!primary?.baseUrl) return unavailable("MODEL_ROUTE_NOT_CONFIGURED");
  let secret: ReturnType<typeof resolveConfiguredSecretRequirement>;
  try {
    secret = resolveConfiguredSecretRequirement(options.configuration, primary.secretRef);
  } catch {
    return unavailable("MODEL_ROUTE_KEY_NOT_CONFIGURED");
  }
  if (secret === null) return unavailable("MODEL_ROUTE_KEY_NOT_CONFIGURED");
  const deadline = AbortSignal.timeout(options.timeoutMs ?? 3_000);
  try {
    const key = (await options.resolveSecret(secret.secretRef, secret.secretVersion)).trim();
    if (key === "") return unavailable("MODEL_ROUTE_KEY_EMPTY");
    const response = await (options.fetch ?? fetch)(
      modelGateway(primary.gateway ?? DEFAULT_MODEL_GATEWAY).addresses(primary.baseUrl).models,
      { headers: { authorization: `Bearer ${key}` }, signal: deadline, redirect: "error" },
    );
    await response.body?.cancel().catch(() => undefined);
    return response.ok ? healthy : unavailable(`MODEL_ROUTE_HTTP_${response.status}`);
  } catch {
    return unavailable(deadline.aborted ? "MODEL_ROUTE_TIMEOUT" : "MODEL_ROUTE_UNREACHABLE");
  }
}
