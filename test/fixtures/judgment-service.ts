import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type JudgmentKind,
  type JudgmentPort,
  type JudgmentSettings,
  type JudgmentsConfiguration,
  ModelEgress,
} from "@himawari-agent/application";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  PiJudge,
  type PiJudgeOptions,
} from "@himawari-agent/runtime-pi";

const MODEL = "claude-2/claude-haiku-5-5";
export const HANGS_UP = Symbol("hangs up");
export const DECLINES = Symbol("declines");

export type JudgmentData = Readonly<Record<string, unknown>>;
export interface AskedJudgment {
  readonly system: string;
  readonly data: JudgmentData;
}

export interface JudgmentService {
  readonly judge: JudgmentPort;
  readonly asked: AskedJudgment[];
  readonly judgments: JudgmentsConfiguration;
  readonly descriptor: ConfiguredPiModelDescriptor;
  close(): Promise<void>;
}

const event = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

function spoken(answer: unknown, stopReason = "end_turn"): string {
  return [
    event("message_start", {
      message: {
        id: "msg-judgment",
        type: "message",
        role: "assistant",
        model: MODEL,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 40, output_tokens: 0 },
      },
    }),
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", {
      index: 0,
      delta: { type: "text_delta", text: JSON.stringify(answer) },
    }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", { delta: { stop_reason: stopReason }, usage: { output_tokens: 12 } }),
    event("message_stop", {}),
  ].join("");
}

function wordsOf(content: unknown): string {
  if (typeof content === "string") return content;
  return (content as { readonly text?: string }[]).map(({ text }) => text ?? "").join("");
}

export async function startJudgmentService(options: {
  readonly kinds: readonly JudgmentKind[];
  readonly settings?: Partial<JudgmentSettings>;
  readonly answer: (asked: AskedJudgment) => unknown;
  readonly onOutcome?: PiJudgeOptions["onOutcome"];
}): Promise<JudgmentService> {
  const asked: AskedJudgment[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const question = {
        system: wordsOf(body.system),
        data: JSON.parse(wordsOf(body.messages[0].content)) as JudgmentData,
      };
      asked.push(question);
      const answer = options.answer(question);
      if (answer === undefined) return;
      if (answer === HANGS_UP) {
        request.socket.destroy();
        return;
      }
      if (answer === null) {
        response.writeHead(402, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "billing", message: "no" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(answer === DECLINES ? spoken("", "refusal") : spoken(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: `magpie:${MODEL}`,
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model: MODEL,
    version: "v1",
    name: MODEL,
    api: "openai-completions",
    nativeApi: "anthropic-messages",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    reasoning: true,
    thinkingLevels: ["low", "medium", "high"],
    input: ["text"],
    cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    contextWindow: 200_000,
    maxTokens: 32_768,
    capabilities: ["text"],
    disclosure: "external_remote",
    secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
  };
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [descriptor],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const judgments: JudgmentsConfiguration = Object.fromEntries(
    options.kinds.map((kind) => [
      kind,
      {
        modelRef: `magpie:${MODEL}`,
        reasonFirst: false,
        minConfidence: 800,
        timeoutMs: 5_000,
        ...options.settings,
      },
    ]),
  );
  return {
    asked,
    judgments,
    descriptor,
    judge: new PiJudge({
      models,
      egress: new ModelEgress({
        key: async () => new Uint8Array([1, 2, 3, 4]),
        sign: (key, message) => Uint8Array.from([...key, ...new TextEncoder().encode(message)]),
      }),
      judgments,
      ...(options.onOutcome === undefined ? {} : { onOutcome: options.onOutcome }),
    }),
    close: async () => {
      await models.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
