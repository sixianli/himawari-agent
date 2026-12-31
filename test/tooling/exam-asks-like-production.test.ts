import type { ModelInvocationPermit } from "@himawari-agent/application";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelJobLimits } from "../../apps/agent-service/src/model-job-calls.ts";
import { MODEL_JOB_NEEDS, type ModelJob } from "../../apps/agent-service/src/model-jobs.ts";
import { createProductionModelComposition } from "../../apps/agent-service/src/production-model-composition.ts";
import { openExaminee } from "../../scripts/evals/examinee.ts";

const MODEL = "thinks-when-asked";
const PROMPT = "照这份材料做";
const ITEMS = 3;
const LEVELS = ["off", "low", "high"] as const;
const COST = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
const ABILITIES = { contextWindow: 200_000, maxTokens: 32_768, thinkingLevels: LEVELS };
const OWNER = "owner-exam";
const AGENT = "agent-exam";
const RUN = "run-exam";

const ENDPOINTS = [
  ["completions", undefined],
  ["messages", "anthropic-messages"],
] as const;

afterEach(() => vi.unstubAllEnvs());

type Body = Record<string, unknown>;

function reads(bodies: Body[]) {
  return async (_url: unknown, init?: { readonly body?: unknown }): Promise<Response> => {
    const raw = init?.body;
    bodies.push(JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw as never)));
    return new Response('{"error":{"message":"seen"}}', {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  };
}

async function askedInProduction(
  job: ModelJob,
  thinkingLevel: (typeof LEVELS)[number],
  nativeApi: "anthropic-messages" | undefined,
): Promise<Body> {
  const bodies: Body[] = [];
  const adapters = createReferenceAdapterSet();
  const composition = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId: OWNER as never,
    agentId: AGENT as never,
    descriptors: [
      {
        ref: `magpie:${MODEL}`,
        provider: "magpie",
        model: MODEL,
        version: "v1",
        routingClass: "primary",
        priority: 1,
        disclosure: "external_remote",
        capabilities: ["text"],
        secretRequirement: {
          secretRef: "magpie-api-key",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
        baseUrl: "http://127.0.0.1:3425/v1",
        name: MODEL,
        api: "openai-completions",
        ...(nativeApi ? { nativeApi } : {}),
        reasoning: true,
        input: ["text"],
        cost: COST,
        ...ABILITIES,
      },
    ],
    handles: adapters.secret,
    secretSource: {
      kind: "macos-keychain",
      productionSuitable: true,
      resolve: async () => "loopback-fixture-key",
    },
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: adapters.clock,
    fetch: reads(bodies) as never,
  });
  const permit: ModelInvocationPermit = {
    assertActive: async () => {},
    markStarted: async () => {},
    releaseReserved: async () => {},
    settle: async () => {},
    settleRejected: async () => {},
    markUnknown: async () => {},
  };
  const gate = {
    context: { ownerId: OWNER, agentId: AGENT, runId: RUN },
    begin: async () => ({ disposition: "fresh", permit }),
  } as never;
  const request = {
    ownerId: OWNER,
    agentId: AGENT,
    runId: RUN,
    threadId: null,
    modelRef: `magpie:${MODEL}`,
    thinkingLevel,
    dataClassification: "private",
    correlationId: "exam",
  } as never;
  const asking =
    job === "thread-title"
      ? composition.generateTitle?.(request, PROMPT, gate)
      : job === "step-results"
        ? composition.generateStepResults?.(request, PROMPT, gate, {
            runId: RUN,
            key: "batch",
            steps: ITEMS,
          })
        : composition.generateMemoryText?.(request, PROMPT, gate, {
            job,
            invocationId: `${job}:1`,
            retryToolCall: false,
            purpose: "other",
          });
  await asking?.catch(() => undefined);
  await composition.close();
  return bodies[0] as Body;
}

async function askedInExam(
  job: ModelJob,
  thinkingLevel: (typeof LEVELS)[number],
  nativeApi: "anthropic-messages" | undefined,
): Promise<Body> {
  vi.stubEnv("EVAL_BASE_URL", "https://models.invalid/v1");
  vi.stubEnv("EVAL_MODEL", MODEL);
  vi.stubEnv("EVAL_MODEL_API", nativeApi ?? "");
  vi.stubEnv("EVAL_MODEL_COST", JSON.stringify(COST));
  vi.stubEnv("EVAL_MODEL_ABILITIES", JSON.stringify(ABILITIES));
  vi.stubEnv("EVAL_THINKING_LEVEL", thinkingLevel);
  vi.stubEnv("EVAL_API_KEY", "loopback-fixture-key");
  const bodies: Body[] = [];
  const examinee = await openExaminee({ capUsd: 1, fetch: reads(bodies) as never });
  await examinee
    .ask(PROMPT, modelJobLimits(job, job === "step-results" ? ITEMS : 0))
    .catch(() => undefined);
  await examinee.close();
  return bodies[0] as Body;
}

describe("[I-261231-cak1] 考试问模型的样子，和线上后台一字不差", () => {
  describe.each(ENDPOINTS)("%s 接口", (_, nativeApi) => {
    it.each(
      (Object.keys(MODEL_JOB_NEEDS) as ModelJob[]).flatMap((job) =>
        LEVELS.map((level) => [job, level] as const),
      ),
    )("%s，想到 %s 这一档", async (job, level) => {
      const production = await askedInProduction(job, level, nativeApi);
      expect(JSON.stringify(production)).toContain(PROMPT);
      expect(await askedInExam(job, level, nativeApi)).toEqual(production);
      if (nativeApi === undefined)
        expect(production["reasoning_effort"]).toBe(level === "off" ? "none" : level);
      else
        expect([production["thinking"], production["output_config"]]).toEqual(
          level === "off"
            ? [{ type: "disabled" }, undefined]
            : [expect.objectContaining({ type: "adaptive" }), { effort: level }],
        );
    });
  });
});
