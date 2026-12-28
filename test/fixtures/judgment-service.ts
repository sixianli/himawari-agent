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

const CHAT_MODEL = "group/himawari-main";
export const JUDGE = "jev/jev-1.16";
export const HANGS_UP = Symbol("hangs up");

export type JudgmentData = Readonly<Record<string, unknown>>;
export interface AskedJudgment {
  readonly system: string;
  readonly questions: Readonly<Record<string, string>>;
  readonly data: JudgmentData;
}

export interface JudgmentService {
  readonly judge: JudgmentPort;
  readonly asked: AskedJudgment[];
  readonly judgments: JudgmentsConfiguration;
  readonly descriptor: ConfiguredPiModelDescriptor;
  close(): Promise<void>;
}

interface Told {
  readonly choice: string;
  readonly confidence: number;
}
interface AskedQuestion {
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}

function decided({ choice, confidence }: Told, { criteria }: AskedQuestion) {
  const likeliest = confidence / 100;
  const others = Object.keys(criteria).filter((name) => name !== choice);
  return {
    type: "choice",
    choice,
    confidence: likeliest,
    probabilities: {
      [choice]: likeliest,
      ...Object.fromEntries(others.map((name) => [name, (1 - likeliest) / others.length])),
    },
  };
}

function answersTo(answer: unknown, questions: Readonly<Record<string, AskedQuestion>>) {
  const told = (answer as { readonly answers?: readonly (Told & { readonly id: string })[] })
    ?.answers ?? [{ ...(answer as Told), id: Object.keys(questions)[0] as string }];
  return Object.fromEntries(
    told.map(({ id, ...one }) => [id, decided(one, questions[id] as AskedQuestion)]),
  );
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
      const questions = body.questions as Readonly<Record<string, AskedQuestion>>;
      const question = {
        system: Object.values(questions)[0]?.instructions ?? "",
        questions: Object.fromEntries(
          Object.entries(questions).map(([id, { instructions }]) => [id, instructions]),
        ),
        data: body.state as JudgmentData,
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
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          model: body.model,
          answers: answersTo(answer, questions),
          usage: { input_tokens: 40, output_tokens: 12 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const descriptor: ConfiguredPiModelDescriptor = {
    ref: `magpie:${CHAT_MODEL}`,
    routingClass: "primary",
    priority: 1,
    provider: "magpie",
    model: CHAT_MODEL,
    version: "v1",
    name: CHAT_MODEL,
    api: "openai-completions",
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
        modelRef: `magpie:${JUDGE}`,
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
