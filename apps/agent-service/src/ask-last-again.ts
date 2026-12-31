import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ProductConfiguration } from "@himawari-agent/application";
import { openReadOnlyDatabase, payloadOf } from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  parseProductConfiguration,
  RestrictedProviderSecretSource,
  RestrictedSecretFileSource,
  stableErrorCode,
} from "@himawari-agent/platform-node";
import {
  ConfiguredPiModelBindingPort,
  parseCacheKeepaliveRequest,
} from "@himawari-agent/runtime-pi";
import { resolveConfiguredModelDescriptorSet } from "./production-model-composition.js";
import { expandConfigurationWithConnectedModels } from "./production-model-connections.js";
import { createProductionModelEgress } from "./production-model-egress.js";

export const ASK_LAST_AGAIN_COMMAND = "ask-last-again";

const ROUNDS = 3;
const MOST_USD = 0.4;
const USUAL_ANSWER_TOKENS = 1_024;
const SMALL_CEILING_TOKENS = 2_048;
const ANSWER_MS = 60_000;
const SESSION_HEADER = "x-magpie-session";
const CEILING_FIELDS = ["max_tokens", "max_completion_tokens"];
const THOUGHT_FIELDS = ["reasoning_content", "reasoning", "reasoning_text", "reasoning_details"];

type Fields = Readonly<Record<string, unknown>>;
type Write = (name: string, fields: Fields) => void;

interface ChatBody extends Fields {
  readonly messages: readonly Fields[];
  readonly tools?: readonly unknown[];
}

interface Kept {
  readonly modelRef: string;
  readonly threadId: string;
  readonly promptTokens: number;
  readonly sentAt: string;
  readonly payload: Fields;
}

interface Caught {
  readonly url: string;
  readonly headers: Headers;
  readonly body: ChatBody;
}

const bytes = (value: unknown): number =>
  value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value));

const isPicture = (part: unknown): boolean =>
  (part as Fields | null)?.["type"] === "image_url" ||
  (part as Fields | null)?.["type"] === "image";

const picturesIn = (message: Fields): readonly unknown[] =>
  Array.isArray(message["content"]) ? message["content"].filter(isPicture) : [];

function thoughtsIn(message: Fields): readonly unknown[] {
  return THOUGHT_FIELDS.flatMap((field) => (message[field] == null ? [] : [message[field]]));
}

function withoutPictures(body: ChatBody): ChatBody {
  return {
    ...body,
    messages: body.messages.map((message) => {
      if (picturesIn(message).length === 0) return message;
      const words = (message["content"] as readonly unknown[]).filter((part) => !isPicture(part));
      return { ...message, content: words.length > 0 ? words : "-" };
    }),
  };
}

function withoutThoughts(body: ChatBody): ChatBody {
  return {
    ...body,
    messages: body.messages.map((message) =>
      Object.fromEntries(
        Object.entries(message).filter(([field]) => !THOUGHT_FIELDS.includes(field)),
      ),
    ),
  };
}

function withoutTools(body: ChatBody): ChatBody {
  const { tools: _tools, tool_choice: _choice, ...rest } = body as Fields;
  return rest as ChatBody;
}

function withSmallCeiling(body: ChatBody): ChatBody {
  return Object.fromEntries(
    Object.entries(body).map(([field, value]) => [
      field,
      CEILING_FIELDS.includes(field) ? SMALL_CEILING_TOKENS : value,
    ]),
  ) as unknown as ChatBody;
}

export function madeOf(body: ChatBody): Fields {
  const pictures = body.messages.flatMap(picturesIn);
  const thoughts = body.messages.flatMap(thoughtsIn);
  const roles: Record<string, number> = {};
  for (const { role } of body.messages) roles[String(role)] = (roles[String(role)] ?? 0) + 1;
  return {
    bytes: bytes(body),
    fields: Object.keys(body).sort(),
    ceiling:
      CEILING_FIELDS.map((field) => body[field]).find((value) => value !== undefined) ?? null,
    roles,
    tools: { count: body.tools?.length ?? 0, bytes: bytes(body.tools) },
    pictures: { count: pictures.length, bytes: bytes(pictures) },
    thoughts: { count: thoughts.length, bytes: bytes(thoughts) },
  };
}

export function waysToAsk(whole: ChatBody): readonly (readonly [string, ChatBody])[] {
  const size = bytes(whole);
  const ways: readonly (readonly [string, ChatBody])[] = [
    ["whole", whole],
    ["words_only", withoutTools(withoutThoughts(withoutPictures(whole)))],
    ["no_pictures", withoutPictures(whole)],
    ["no_thoughts", withoutThoughts(whole)],
    ["no_tools", withoutTools(whole)],
    ["small_ceiling", withSmallCeiling(whole)],
  ];
  return ways.filter(([name, body]) => name === "whole" || bytes(body) !== size);
}

function newestKept(database: ReturnType<typeof openReadOnlyDatabase>, scope: Fields): Kept | null {
  const row = database
    .prepare(
      `SELECT k.model_ref, k.thread_id, k.prompt_tokens, k.sent_at, p.*
      FROM cache_keepalive_states k JOIN payloads p ON p.ref = k.payload_ref
      WHERE k.owner_id = ? AND k.agent_id = ? ORDER BY k.sent_at DESC LIMIT 1`,
    )
    .get(scope["ownerId"], scope["agentId"]) as Fields | undefined;
  return row === undefined
    ? null
    : {
        modelRef: String(row["model_ref"]),
        threadId: String(row["thread_id"]),
        promptTokens: Number(row["prompt_tokens"]),
        sentAt: String(row["sent_at"]),
        payload: row,
      };
}

async function answered(caught: Caught, body: ChatBody, session: string): Promise<Fields> {
  const headers = new Headers(caught.headers);
  headers.delete("content-length");
  headers.set(SESSION_HEADER, session);
  const started = performance.now();
  const passed = () => Math.round(performance.now() - started);
  const response = await fetch(caught.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  const headersMs = passed();
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    return { status: response.status, headersMs };
  }
  const decoder = new TextDecoder();
  let waiting = "";
  let firstMs: number | null = null;
  let firstSaidMs: number | null = null;
  let usage: Fields = {};
  for await (const chunk of response.body) {
    waiting += decoder.decode(chunk, { stream: true });
    const lines = waiting.split("\n");
    waiting = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data) as {
        readonly usage?: Fields;
        readonly choices?: readonly { readonly delta?: Fields }[];
      };
      usage = event.usage ?? usage;
      const delta = event.choices?.[0]?.delta;
      if (delta === undefined) continue;
      firstMs ??= passed();
      if (delta["content"] || delta["tool_calls"]) firstSaidMs ??= passed();
    }
  }
  return {
    status: response.status,
    headersMs,
    firstMs,
    firstSaidMs,
    doneMs: passed(),
    input: usage["prompt_tokens"] ?? null,
    cached: (usage["prompt_tokens_details"] as Fields | undefined)?.["cached_tokens"] ?? null,
    output: usage["completion_tokens"] ?? null,
  };
}

export async function askLastAgain(options: {
  readonly configuration: ProductConfiguration;
  readonly secretDirectory: string;
  readonly write: Write;
}): Promise<boolean> {
  const { configuration, secretDirectory, write } = options;
  const { ownerId, agentId } = configuration;
  const database = openReadOnlyDatabase(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
  );
  const keys = new RestrictedSecretFileSource(secretDirectory);
  const secrets = new RestrictedProviderSecretSource(secretDirectory);
  try {
    const kept = newestKept(database, { ownerId, agentId });
    const payload = kept === null ? null : payloadOf(kept.payload);
    if (kept === null || payload === null) {
      write("nothing_kept", {});
      return true;
    }
    const [payloadKey] = configuration.secretReferences.filter(
      ({ purpose }) => purpose === "payload-encryption",
    );
    if (payloadKey === undefined) throw new Error("ASK_LAST_AGAIN_KEY_REFERENCE_MISSING");
    const protector = new EnvelopePayloadProtector({
      keys,
      activeKey: { keyRef: payloadKey.ref, kekVersion: payloadKey.version, dekVersion: "dek-v1" },
    });
    const request = parseCacheKeepaliveRequest(
      JSON.parse(
        new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload })),
      ),
    );
    const { configuration: expanded } = await expandConfigurationWithConnectedModels(
      configuration,
      { resolveSecret: secrets.resolve.bind(secrets) },
    );
    const models = new ConfiguredPiModelBindingPort({
      descriptors: resolveConfiguredModelDescriptorSet(expanded).generation,
      secretSource: secrets,
    });
    try {
      const { model, modelRuntime, resolveSecret } = await models.resolve(kept.modelRef);
      if (resolveSecret === undefined) throw new Error("ASK_LAST_AGAIN_MODEL_NOT_CONFIGURED");
      const seen = database
        .prepare(
          `SELECT DISTINCT fingerprint FROM sensitive_interceptions
          WHERE owner_id = ? AND agent_id = ? AND category = 'password'`,
        )
        .all(ownerId, agentId) as { readonly fingerprint: string }[];
      const egress = createProductionModelEgress(
        configuration,
        { keys },
        {
          reportEgress: () => undefined,
          passwordsSeen: async () => new Set(seen.map(({ fingerprint }) => fingerprint)),
        },
      );
      const exchange = egress.exchange({
        ownerId,
        agentId,
        threadId: kept.threadId as never,
        source: "chat",
        purpose: "chat",
      });
      let caught: Caught | undefined;
      const stream = await modelRuntime.streamSimple(model, request.context, {
        ...request.options,
        apiKey: await resolveSecret(),
        maxRetries: 0,
        fetch: exchange.wrapFetch(async (input: string | URL | Request, init?: RequestInit) => {
          caught = {
            url: String(input),
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body)) as ChatBody,
          };
          return new Response("{}", { status: 400 });
        }),
      });
      await stream.result();
      if (caught === undefined || !Array.isArray(caught.body.messages))
        throw new Error("ASK_LAST_AGAIN_REQUEST_NOT_BUILT");
      const { body } = caught;
      write("made_of", {
        model: kept.modelRef,
        sentAt: kept.sentAt,
        promptTokens: kept.promptTokens,
        ...madeOf(body),
      });
      const { input, output, cacheRead } = model.cost;
      const wayUsd =
        (kept.promptTokens * (input + (ROUNDS - 1) * cacheRead) +
          ROUNDS * USUAL_ANSWER_TOKENS * output) /
        1_000_000;
      const all = waysToAsk(body);
      const affordable = wayUsd > 0 ? Math.floor(MOST_USD / wayUsd) : 1;
      const ways = all.slice(0, Math.max(1, affordable));
      write("ways", {
        asked: ways.map(([name]) => name),
        tooDear: all.slice(ways.length).map(([name]) => name),
        aboutUsd: Number((wayUsd * ways.length).toFixed(3)),
      });
      const sessions = new Map(ways.map(([name]) => [name, randomUUID()]));
      let allAnswered = true;
      for (let round = 1; round <= ROUNDS; round += 1)
        for (const [name, asked] of ways) {
          const answer = await answered(caught, asked, sessions.get(name) ?? name).catch(() => ({
            status: null,
          }));
          write("asked", { way: name, round, ...answer });
          allAnswered &&= answer["status"] === 200;
        }
      return allAnswered;
    } finally {
      await models.close();
    }
  } finally {
    database.close();
  }
}

export async function runAskLastAgain(
  args: readonly string[],
  output: { write(text: string): unknown },
): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: { config: { type: "string" }, "secret-dir": { type: "string" } },
  });
  if (!values.config || !values["secret-dir"]) throw new Error("ASK_LAST_AGAIN_ARGUMENT_MISSING");
  const configuration = parseProductConfiguration(
    JSON.parse(await readFile(values.config, "utf8")),
    new Date().toISOString(),
  );
  const write: Write = (name, fields) =>
    output.write(`OPS_MODEL last_${name} ${JSON.stringify(fields)}\n`);
  try {
    const answered = await askLastAgain({
      configuration,
      secretDirectory: values["secret-dir"],
      write,
    });
    return answered ? 0 : 1;
  } catch (error) {
    write("failed", { code: stableErrorCode(error) });
    return 1;
  }
}
