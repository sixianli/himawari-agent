import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import type { ProductConfiguration } from "@himawari-agent/application";
import type { JudgmentKind, JudgmentSettings } from "@himawari-agent/application/runtime-port";
import {
  parseProductConfiguration,
  RestrictedProviderSecretSource,
  RestrictedSecretFileSource,
  stableErrorCode,
} from "@himawari-agent/platform-node";
import {
  ConfiguredPiModelBindingPort,
  PiJudge,
  PiModelTransport,
} from "@himawari-agent/runtime-pi";
import {
  MODEL_CHECK_PROMPT,
  MODEL_CHECK_TIMEOUT_MS,
  resolveConfiguredModelDescriptorSet,
} from "./production-model-composition.js";
import {
  expandConfigurationWithConnectedModels,
  modelConnections,
  readPlanUsage,
} from "./production-model-connections.js";
import { createProductionModelEgress } from "./production-model-egress.js";

export const TRY_CONNECTIONS_COMMAND = "try-connections";
const MOST_ANSWER_TOKENS = 512;

export interface ConnectionTry {
  readonly step: "models" | "chat" | "judgment" | "usage";
  readonly connection?: string;
  readonly model?: string;
  readonly ok: boolean;
  readonly code?: string;
  readonly ms: number;
  readonly count?: number;
}

export interface TryConnectionsOptions {
  readonly configuration: ProductConfiguration;
  readonly secretDirectory: string;
  readonly fetch?: typeof fetch;
}

type Outcome = Pick<ConnectionTry, "ok" | "code" | "count">;

async function timed(
  what: Pick<ConnectionTry, "step" | "connection" | "model">,
  attempt: () => Promise<Outcome>,
): Promise<ConnectionTry> {
  const started = performance.now();
  const outcome = await attempt().catch(
    (error: unknown): Outcome => ({ ok: false, code: stableErrorCode(error) }),
  );
  return { ...what, ...outcome, ms: Math.round(performance.now() - started) };
}

function oneJudgmentForEachModel(
  configuration: ProductConfiguration,
): readonly (readonly [JudgmentKind, JudgmentSettings])[] {
  const kinds = Object.entries(configuration.runPolicy?.judgments ?? {}) as [
    JudgmentKind,
    JudgmentSettings,
  ][];
  return [...new Map(kinds.map((entry) => [entry[1].modelRef, entry])).values()];
}

export async function tryConnections(
  options: TryConnectionsOptions,
): Promise<readonly ConnectionTry[]> {
  const { configuration, secretDirectory } = options;
  const send = options.fetch === undefined ? {} : { fetch: options.fetch };
  const secrets = new RestrictedProviderSecretSource(secretDirectory);
  const egress = createProductionModelEgress(configuration, {
    keys: new RestrictedSecretFileSource(secretDirectory),
  });
  const models = new ConfiguredPiModelBindingPort({
    descriptors: resolveConfiguredModelDescriptorSet(configuration).generation,
    secretSource: secrets,
  });
  const readSecret = { resolveSecret: secrets.resolve.bind(secrets), ...send };
  const tries: ConnectionTry[] = [];
  try {
    tries.push(
      await timed({ step: "models" }, async () => {
        const { configuration: expanded, listed } = await expandConfigurationWithConnectedModels(
          configuration,
          readSecret,
        );
        const count = expanded.modelDescriptors.length - configuration.modelDescriptors.length;
        return { ok: listed && count > 0, count };
      }),
    );
    for (const { primary } of modelConnections(configuration))
      tries.push(
        await timed(
          { step: "chat", connection: primary.provider, model: primary.model },
          async () => {
            const { descriptor, resolveSecret } = await models.resolve(primary.ref);
            if (!descriptor || !resolveSecret) return { ok: false, code: "MODEL_NOT_CONFIGURED" };
            let answer = "";
            const transport = new PiModelTransport({
              egress,
              models,
              payloads: {
                readText: async () => MODEL_CHECK_PROMPT,
                writeText: async ({ content }) => {
                  answer += content;
                  return "kept-nowhere";
                },
              },
              clock: { now: () => new Date().toISOString() },
              maxOutputTokens: MOST_ANSWER_TOKENS,
              requestTimeoutMs: MODEL_CHECK_TIMEOUT_MS,
              omitThinking: true,
              ...send,
            });
            const id = randomUUID();
            for await (const event of transport.invoke({
              descriptor,
              request: {
                invocationId: id,
                runId: id as never,
                modelRef: primary.ref,
                inputRef: id,
                dataClassification: "private",
                allowedDisclosureRef: id,
                secretHandleRefs: [],
                correlationId: id,
              },
              secretValues: [await resolveSecret()],
            })) {
              if (event.type === "model.failed") return { ok: false, code: event.errorCode };
              if (event.type === "model.completed")
                return { ok: answer.length > 0, count: answer.length };
            }
            return { ok: false, code: "MODEL_ANSWER_MISSING" };
          },
        ),
      );
    for (const [kind, settings] of oneJudgmentForEachModel(configuration))
      tries.push(
        await timed({ step: "judgment", model: settings.modelRef }, async () => {
          const judge = new PiJudge({ models, egress, judgments: { [kind]: settings }, ...send });
          const { choice } = await judge.judge({
            kind,
            instructions: "晴天的时候，天空是不是蓝的？",
            choices: ["yes", "no"],
            data: {},
          });
          return { ok: choice === "yes" };
        }),
      );
    tries.push(
      await timed({ step: "usage" }, async () => {
        const usage = (await readPlanUsage(configuration, readSecret)) as
          | { readonly data: readonly unknown[] }
          | undefined;
        return { ok: true, count: usage?.data.length ?? 0 };
      }),
    );
    return tries;
  } finally {
    await models.close();
  }
}

export async function runTryConnections(
  args: readonly string[],
  output: { write(text: string): unknown },
): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: { config: { type: "string" }, "secret-dir": { type: "string" } },
  });
  if (!values.config || !values["secret-dir"]) throw new Error("TRY_CONNECTIONS_ARGUMENT_MISSING");
  const configuration = parseProductConfiguration(
    JSON.parse(await readFile(values.config, "utf8")),
    new Date().toISOString(),
  );
  const tries = await tryConnections({ configuration, secretDirectory: values["secret-dir"] });
  for (const each of tries) output.write(`${JSON.stringify(each)}\n`);
  return tries.every(({ ok }) => ok) ? 0 : 1;
}
