import {
  type RunPolicyConfiguration,
  type WebProviderId,
  webProviderEgress,
} from "@himawari-agent/application";
import {
  ANY_PUBLIC_HTTPS_SITE,
  createPublicWebDispatcher,
  OembedSitePostReader,
  PublicWebPictureReader,
  type SitePostReader,
  type WebPictureReader,
  type WebProviderDispatcher,
  type WebProviderSecrets,
} from "@himawari-agent/platform-node";
import { isPublicEgressAddress } from "@himawari-agent/runtime-sandbox/public-address";
import type { WebProviderSecretBinding } from "./production-file-read-workflow.js";
import {
  runWebFetch,
  runWebSearch,
  type WebToolOutcome,
  webProviderFactory,
} from "./web-tool-run.js";

export interface ProductionHostWebInput {
  readonly tool: "web_search" | "web_fetch";
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly providers: readonly WebProviderId[];
  readonly secrets: readonly WebProviderSecretBinding[];
  readonly maximumBytes: number;
  readonly pictureBytes?: number;
  readonly signal?: AbortSignal;
}

export interface ProductionHostWeb {
  execute(input: ProductionHostWebInput): Promise<WebToolOutcome>;
}

export interface WebReadFailure {
  readonly event: "web.read_failed" | "web.provider_failed";
  readonly tool: "web_search" | "web_fetch";
  readonly code: string;
  readonly providers: readonly string[];
}

export interface WebProviderSecretReader {
  resolve(secretRef: string, secretVersion: string): Promise<string>;
}

async function resolveSecrets(
  reader: WebProviderSecretReader,
  bindings: readonly WebProviderSecretBinding[],
): Promise<WebProviderSecrets> {
  const deepseek = bindings.find(({ provider }) => provider === "deepseek");
  if (!deepseek) return {};
  try {
    return { deepseek: await reader.resolve(deepseek.secretRef, deepseek.secretVersion) };
  } catch {
    return {};
  }
}

export function createProductionHostWeb(options: {
  readonly secrets: WebProviderSecretReader;
  readonly dispatcher: WebProviderDispatcher;
  readonly sitePosts?: SitePostReader;
  readonly pictures?: WebPictureReader;
  readonly onReadFailed?: (failure: WebReadFailure) => void;
}): ProductionHostWeb {
  const run = async (input: ProductionHostWebInput): Promise<WebToolOutcome> => {
    const secrets = await resolveSecrets(options.secrets, input.secrets);
    const common = {
      providers: input.providers,
      create: webProviderFactory(secrets, options.dispatcher),
      ...(input.signal ? { signal: input.signal } : {}),
    };
    return input.tool === "web_search"
      ? runWebSearch({
          ...common,
          query: String(input.arguments["query"]),
          limit: (input.arguments["limit"] as number | undefined) ?? 5,
        })
      : runWebFetch({
          ...common,
          url: String(input.arguments["url"]),
          offset: (input.arguments["offset"] as number | undefined) ?? 0,
          maximumBytes: input.maximumBytes,
          ...(options.sitePosts ? { sitePosts: options.sitePosts } : {}),
          ...(options.pictures && input.pictureBytes !== undefined
            ? { pictures: { reader: options.pictures, maximumBytes: input.pictureBytes } }
            : {}),
        });
  };
  return {
    async execute(input) {
      const report = (
        code: string,
        event: WebReadFailure["event"] = "web.read_failed",
        providers: readonly WebProviderId[] = input.providers,
      ) => options.onReadFailed?.({ event, tool: input.tool, code, providers: [...providers] });
      try {
        const outcome = await run(input);
        if (!outcome.ok) report(outcome.code ?? "WEB_READ_FAILED");
        for (const { provider, code } of outcome.fellBackFrom ?? [])
          report(code, "web.provider_failed", [provider]);
        return outcome;
      } catch (error) {
        report(
          error instanceof Error && /^[A-Z][A-Z0-9_]{0,63}$/u.test(error.message)
            ? error.message
            : "WEB_READ_FAILED",
        );
        throw error;
      }
    },
  };
}

export function createConfiguredHostWeb(input: {
  readonly runPolicy: RunPolicyConfiguration | undefined;
  readonly secrets: WebProviderSecretReader;
  readonly onReadFailed?: (failure: WebReadFailure) => void;
}): ProductionHostWeb | undefined {
  const routes = [input.runPolicy?.publicSearch, input.runPolicy?.publicFetch].filter(
    (route) => route !== undefined,
  );
  if (!routes.length) return undefined;
  const anySite = input.runPolicy?.publicFetch
    ? createPublicWebDispatcher({
        allowedTargets: ANY_PUBLIC_HTTPS_SITE,
        isPublicAddress: isPublicEgressAddress,
      })
    : undefined;
  return createProductionHostWeb({
    secrets: input.secrets,
    ...(input.onReadFailed ? { onReadFailed: input.onReadFailed } : {}),
    ...(anySite
      ? {
          sitePosts: new OembedSitePostReader({ dispatcher: anySite }),
          pictures: new PublicWebPictureReader({ dispatcher: anySite }),
        }
      : {}),
    dispatcher: createPublicWebDispatcher({
      allowedTargets: [...new Set(routes.flatMap((route) => webProviderEgress(route.providers)))],
      isPublicAddress: isPublicEgressAddress,
    }),
  });
}
