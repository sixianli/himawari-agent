import { readdirSync } from "node:fs";
import path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import {
  embeddingIdentity,
  fixedTimeZone,
  JINA_V5_SMALL_INT8_PROFILE,
  RecallPickJudgment,
  type RecallPickPort,
} from "@himawari-agent/application";
import {
  ConversationTurnService,
  conversationRecallTokens,
  EgressEmbedder,
  LOCAL_ONNX_BASE_URL,
} from "@himawari-agent/memory-engine";
import { LocalOnnxEmbeddingRuntime } from "@himawari-agent/platform-node";
import {
  admissionCostForConfiguredPiModel,
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
} from "@himawari-agent/runtime-pi";
import { testModelEgress } from "@himawari-agent/testing";
import { ProductionConversationRecall } from "../../apps/agent-service/src/production-conversation-recall.ts";
import {
  HIMAWARI_IDENTITY,
  runCapabilityNotice,
} from "../../apps/agent-service/src/production-run-policy.ts";
import { createEvalBudget } from "../../scripts/evals/eval-budget.mjs";
import { API_KEY, EVAL_MODEL, EVAL_UPSTREAM } from "../../scripts/evals/eval-model.ts";
import { judgeUnderTest } from "../../scripts/evals/judge-under-test.ts";
import { agentId, type Harness, ownerId } from "../fixtures/device-api-harness.ts";
import { startModelRelay } from "../integration/tool-use/relay.ts";

const PLAN_PROVIDER = "opencode-go";
const PLAN_MESSAGES = "https://opencode.ai/inference/go/anthropic/v1";
const JUDGE_CAP_USD = 0.01;
const ANSWER_CAP_USD = 0.04;
const ANSWER_TOKENS = 4_096;
const CONTEXT_WINDOW = 200_000;
const INDEX_BATCH = 100;
const PROVIDER_REQUEST_MS = 60_000;

export interface RealModels {
  readonly instruction: string;
  readonly descriptor: ConfiguredPiModelDescriptor &
    ReturnType<typeof admissionCostForConfiguredPiModel>;
  readonly models: ConfiguredPiModelBindingPort;
  readonly recallPick: RecallPickPort;
  readonly conversationRecall: ProductionConversationRecall;
  attached(): readonly string[];
  index(): Promise<number>;
  close(): Promise<void>;
}

function seeingModel(): Model<Api> | null {
  const id = process.env["HIMAWARI_E2E_SEEING_MODEL"]?.trim();
  if (!id) return null;
  const offered = (getBuiltinModels(PLAN_PROVIDER) as readonly Model<Api>[]).find(
    (model) => model.id === id,
  );
  if (!offered?.input.includes("image")) throw new Error(`IOS_E2E_MODEL_CANNOT_SEE ${id}`);
  return offered;
}

const asksThroughMessages = ({ api }: Model<Api>) => api === "openai-completions";

function seeingDescriptor(offered: Model<Api>, baseUrl: string): ConfiguredPiModelDescriptor {
  return {
    ...answeringModel(baseUrl),
    ref: `magpie:${offered.id}`,
    model: offered.id,
    name: offered.id,
    ...(asksThroughMessages(offered) ? { nativeApi: "anthropic-messages" as const } : {}),
    reasoning: true,
    thinkingLevels: getSupportedThinkingLevels(offered),
    input: ["text", "image"],
    cost: offered.cost,
    contextWindow: offered.contextWindow,
  };
}

function answeringModel(baseUrl: string): ConfiguredPiModelDescriptor {
  return {
    ref: `real:${EVAL_MODEL.model}`,
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model: EVAL_MODEL.model,
    version: "v1",
    name: EVAL_MODEL.model,
    api: "openai-completions",
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: EVAL_MODEL.cost,
    contextWindow: CONTEXT_WINDOW,
    maxTokens: ANSWER_TOKENS,
    capabilities: ["text", "tool_calling"],
    disclosure: "external_remote",
    secretRequirement: {
      secretRef: "ios-e2e-real-model",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
  };
}

async function realEmbedder(stateRoot: string) {
  const profile = JINA_V5_SMALL_INT8_PROFILE;
  const dimensions = profile.dimensions[0] ?? 0;
  const [artifactSha256] = readdirSync(path.join(stateRoot, "models", profile.model));
  if (!artifactSha256) throw new Error("IOS_E2E_EMBEDDING_MODEL_MISSING");
  const runtime = new LocalOnnxEmbeddingRuntime({
    stateRoot,
    profile,
    dimensions,
    artifactSha256,
  });
  await runtime.start();
  if (runtime.state !== "ready") throw new Error(`IOS_E2E_EMBEDDING_${runtime.state}`);
  const embedder = new EgressEmbedder({
    egress: testModelEgress(),
    baseUrl: LOCAL_ONNX_BASE_URL,
    profile,
    identity: embeddingIdentity({
      provider: profile.provider,
      model: profile.model,
      dimensions,
      artifactSha256,
    }),
    dimensions,
    fetch: runtime.fetch as typeof fetch,
  });
  embedder.bindBoundary((_request, send) => send(), PROVIDER_REQUEST_MS);
  return { embedder, profile, close: () => runtime.close() };
}

export async function realModels(
  h: Harness,
  options: {
    readonly embeddingState: string;
    readonly now: () => string;
    readonly note: (line: string) => void;
  },
): Promise<RealModels> {
  const seeing = seeingModel();
  const relay = await startModelRelay({
    upstream: seeing
      ? asksThroughMessages(seeing)
        ? PLAN_MESSAGES
        : seeing.baseUrl
      : EVAL_UPSTREAM,
    apiKey: API_KEY,
    fetch: (url, init) => fetch(url, init as RequestInit),
    budget: createEvalBudget({ capUsd: ANSWER_CAP_USD, price: seeing?.cost ?? EVAL_MODEL.cost }),
    defaultMaxOutputTokens: ANSWER_TOKENS,
  });
  const descriptor = seeing
    ? seeingDescriptor(seeing, relay.baseUrl)
    : answeringModel(relay.baseUrl);
  const { embedder, profile, close } = await realEmbedder(options.embeddingState);
  const failed = (what: string) => (error: unknown) =>
    options.note(`${what} ${error instanceof Error ? error.message : String(error)}`);
  const timeZone = fixedTimeZone("Asia/Tokyo");
  const turns = new ConversationTurnService({
    store: h.repository.conversationTurns(),
    threads: h.repository.threadRepository(),
    readTexts: ({ refs }) => Promise.allSettled(refs.map((ref) => h.readText(ref))),
    embedder,
    embeddableClassifications: ["public", "private"],
    minimumSimilarity: profile.chatMinimumSimilarity,
    queryChunkChars: profile.queryChunkChars,
    onEmbeddingFailure: failed("EMBEDDING_FAILED"),
    onIndexFailure: failed("INDEX_FAILED"),
    timeZone,
    now: options.now,
  });
  const { judge } = judgeUnderTest(["recallPick"], (price) =>
    createEvalBudget({ capUsd: JUDGE_CAP_USD, price }),
  );
  const picking = new RecallPickJudgment(judge);
  let attached: readonly string[] = [];
  return {
    instruction: `${HIMAWARI_IDENTITY}\n\n${runCapabilityNotice({ coding: false })}`,
    descriptor: { ...descriptor, ...admissionCostForConfiguredPiModel(descriptor) },
    models: new ConfiguredPiModelBindingPort({
      descriptors: [descriptor],
      secretSource: { productionSuitable: true, resolve: async () => API_KEY },
    }),
    recallPick: {
      pick: async (request, signal) => {
        const picked = await picking.pick(request, signal);
        attached = request.turns
          .filter(({ id }) => picked.turns.has(id))
          .map(({ lines }) => lines.map(({ text }) => text).join("\n"));
        options.note(
          `RECALL_PICK offered=${request.turns.length} attached=${attached.length} complete=${picked.complete}`,
        );
        return picked;
      },
    },
    attached: () => attached,
    conversationRecall: new ProductionConversationRecall({
      turns,
      payloads: h.repository.payloadStore(ownerId, agentId),
      protector: h.protector,
      embedWithin: (_context, operation) => operation(),
      maximumTokens: conversationRecallTokens(CONTEXT_WINDOW),
      providerRequestMs: PROVIDER_REQUEST_MS,
      timeZone,
      now: options.now,
      onFailure: failed("RECALL_FAILED"),
    }),
    index: async () => {
      let indexed = 0;
      for (;;) {
        const more = await turns.indexDue({ ownerId, agentId, limit: INDEX_BATCH });
        if (more === 0) return indexed;
        indexed += more;
      }
    },
    close: async () => {
      await relay.close();
      await close();
    },
  };
}
