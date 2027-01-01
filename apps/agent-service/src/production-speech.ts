import {
  type ClockPort,
  type ConfiguredCompletionsGenerationModelDescriptor,
  DEFAULT_MODEL_GATEWAY,
  type ProductConfiguration,
  SpeechAllowance,
  type SpeechAllowanceStorePort,
  type SpeechConfiguration,
} from "@himawari-agent/application";
import {
  DASHSCOPE_QWEN_TTS_PATH,
  DashScopeSpeech,
  type SpeechSynthesisPort,
} from "@himawari-agent/platform-node";
import { modelGateway } from "@himawari-agent/runtime-pi";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

export interface SecretReader {
  resolve(secretRef: string, secretVersion: string): Promise<string>;
}

interface SpeechRoute {
  readonly url: string;
  readonly secretRef: string | null;
}

function speechRoute(
  configuration: ProductConfiguration,
  speech: SpeechConfiguration,
): SpeechRoute {
  if ("baseUrl" in speech)
    return {
      url: `${speech.baseUrl.replace(/\/+$/u, "")}${DASHSCOPE_QWEN_TTS_PATH}`,
      secretRef: speech.secretRef,
    };
  const connected = configuration.modelDescriptors.find(
    (descriptor): descriptor is ConfiguredCompletionsGenerationModelDescriptor =>
      descriptor.ref === speech.magpieModelRef && descriptor.role === "primary",
  );
  const { speechUrl } = modelGateway(connected?.gateway ?? DEFAULT_MODEL_GATEWAY);
  if (!connected?.baseUrl || speechUrl === null) throw new Error("SPEECH_CONNECTION_MISSING");
  return {
    url: speechUrl(connected.baseUrl, speech.provider, DASHSCOPE_QWEN_TTS_PATH),
    secretRef: connected.secretRef,
  };
}

export function createProductionSpeech(
  configuration: ProductConfiguration,
  secrets: SecretReader,
  allowance: { readonly store: SpeechAllowanceStorePort; readonly clock: ClockPort },
  fetchImplementation?: typeof fetch,
): SpeechSynthesisPort | undefined {
  const speech = configuration.speech;
  if (!speech) return undefined;
  const route = speechRoute(configuration, speech);
  const secret = resolveConfiguredSecretRequirement(configuration, route.secretRef);
  if (secret === null) throw new Error("SPEECH_SECRET_MISSING");
  return new DashScopeSpeech({
    configuration: speech,
    url: route.url,
    allowance: new SpeechAllowance({ ...allowance, limit: speech.monthly }),
    key: async () => (await secrets.resolve(secret.secretRef, secret.secretVersion)).trim(),
    ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
  });
}
