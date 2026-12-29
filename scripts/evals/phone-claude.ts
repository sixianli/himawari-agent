import { randomUUID } from "node:crypto";
import { ModelEgress, type PhoneTalkModelPort } from "@himawari-agent/application";
import {
  ConfiguredPiModelBindingPort,
  PHONE_TALK_LIMITS,
  PiPhoneTalk,
} from "@himawari-agent/runtime-pi";
import {
  type EvalBudget,
  EvalBudgetExceeded,
  type EvalPrice,
  usageFromResponseText,
} from "./eval-budget.mjs";

const PLAN = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const STAND_IN = "http://127.0.0.1/v1";
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const CONTEXT_WINDOW = 200_000;
const ATTEMPTS = 4;

export interface PhoneModel {
  readonly model: string;
  readonly price: EvalPrice;
  readonly budget: EvalBudget;
  readonly answersInJson?: boolean;
}

export interface PhoneModelRequests {
  over?: EvalBudgetExceeded;
  refused: number;
}

function flowing(
  { price, budget, answersInJson }: PhoneModel,
  session: string,
  requests: PhoneModelRequests,
): typeof fetch {
  return async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    body["model"] = String(body["model"]).replace(/^.*\//u, "");
    if (answersInJson) body["response_format"] = { type: "json_object" };
    const written = JSON.stringify(body);
    const headers = new Headers(init?.headers);
    headers.set("x-opencode-session", session);
    let admission: ReturnType<EvalBudget["admit"]>;
    try {
      admission = budget.admit({
        requestBytes: Buffer.byteLength(written),
        maxOutputTokens: PHONE_TALK_LIMITS.maxOutputTokens,
        price,
      });
    } catch (error) {
      if (error instanceof EvalBudgetExceeded) requests.over = error;
      throw error;
    }
    let response: Response;
    try {
      response = await fetch(String(input).replace(STAND_IN, PLAN), {
        ...init,
        headers,
        body: written,
      });
    } catch (error) {
      admission.settle({});
      throw error;
    }
    if (!response.ok || !response.body) {
      requests.refused += 1;
      admission.settle({});
      return response;
    }
    const [heard, counted] = response.body.tee();
    void new Response(counted).text().then(
      (all) => admission.settle(usageFromResponseText(all)),
      () => admission.settle(undefined),
    );
    return new Response(heard, { status: response.status, headers: response.headers });
  };
}

export function phoneTalker(
  talker: PhoneModel,
  requests: PhoneModelRequests,
  session = `himawari-phone-call-eval-${randomUUID()}`,
): PhoneTalkModelPort {
  const modelRef = `magpie:opencode-go/${talker.model}`;
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: modelRef,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: `opencode-go/${talker.model}`,
        version: "v1",
        name: talker.model,
        api: "openai-completions",
        baseUrl: STAND_IN,
        reasoning: true,
        input: ["text"],
        cost: talker.price,
        contextWindow: CONTEXT_WINDOW,
        maxTokens: PHONE_TALK_LIMITS.maxOutputTokens,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: {
          secretRef: "eval",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => API_KEY },
  });
  return new PiPhoneTalk({
    ...PHONE_TALK_LIMITS,
    binding: () => models.resolve(modelRef),
    modelRef,
    egress: new ModelEgress({
      key: async () => new Uint8Array(32),
      sign: (key, message) => Uint8Array.from([...key, ...new TextEncoder().encode(message)]),
    }),
    fetch: flowing(talker, session, requests),
  });
}

export async function answeredInJson<Answer>(
  model: PhoneTalkModelPort,
  request: Parameters<PhoneTalkModelPort["next"]>[0],
  read: (answer: unknown) => Answer,
  requests: PhoneModelRequests,
): Promise<Answer> {
  let last: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    let output = "";
    try {
      output = await model.next(request, new AbortController().signal, () => undefined);
      return read(JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1)));
    } catch (error) {
      if (requests.over) throw requests.over;
      last = new Error(`${(error as Error).message}：${output.slice(0, 120)}`, { cause: error });
    }
  }
  throw last;
}
