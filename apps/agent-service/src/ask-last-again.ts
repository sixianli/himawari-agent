import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
  requestWithHistory,
} from "@himawari-agent/runtime-pi";
import { resolveConfiguredModelDescriptorSet } from "./production-model-composition.js";
import { expandConfigurationWithConnectedModels } from "./production-model-connections.js";
import { createProductionModelEgress } from "./production-model-egress.js";

export const ASK_LAST_AGAIN_COMMAND = "ask-last-again";

const ROUNDS = 3;
const RESTED_ROUNDS = 3;
const REST_MS = 60_000;
const RESTED_WAYS = ["whole", "no_pictures", "words_only"];
const MOST_USD = 0.4;
const USUAL_ANSWER_TOKENS = 1_024;
const SMALL_CEILING_TOKENS = 2_048;
const ANSWER_MS = 60_000;
const SESSION_HEADER = "x-magpie-session";
const CEILING_FIELDS = ["max_tokens", "max_completion_tokens"];
const THOUGHT_FIELDS = ["reasoning_content", "reasoning", "reasoning_text", "reasoning_details"];

type Context = Parameters<typeof requestWithHistory>[1];
type Fields = Readonly<Record<string, unknown>>;
type Write = (name: string, fields: Fields) => void;
type Rest = (milliseconds: number) => Promise<unknown>;

interface ChatBody extends Fields {
  readonly messages: readonly Fields[];
  readonly tools?: readonly unknown[];
}

interface Heaviest {
  readonly segmentId: string;
  readonly length: number;
  readonly promptTokens: number;
  readonly sentAt: string;
}

interface Talk {
  readonly name: "newest" | "heaviest";
  readonly promptTokens: number;
  readonly sentAt: string;
  readonly context: Context;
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

function withoutToolTalk(body: ChatBody): ChatBody {
  return {
    ...body,
    messages: body.messages.flatMap(({ tool_calls: calls, ...message }) =>
      message["role"] === "tool"
        ? []
        : [calls === undefined || message["content"] ? message : { ...message, content: "-" }],
    ),
  };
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
  const roles: Record<string, { count: number; bytes: number }> = {};
  for (const message of body.messages) {
    const sum = roles[String(message["role"])] ?? { count: 0, bytes: 0 };
    roles[String(message["role"])] = { count: sum.count + 1, bytes: sum.bytes + bytes(message) };
  }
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
    ["words_only", withoutTools(withoutToolTalk(withoutThoughts(withoutPictures(whole))))],
    ["no_pictures", withoutPictures(whole)],
    ["no_thoughts", withoutThoughts(whole)],
    ["no_tools", withoutTools(whole)],
    ["no_tool_talk", withoutToolTalk(whole)],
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

function heaviestLately(
  database: ReturnType<typeof openReadOnlyDatabase>,
  scope: Fields,
  kept: Kept,
): Heaviest | null {
  const call = database
    .prepare(
      `SELECT u.input_tokens, u.occurred_at
      FROM model_usage_observations u
      JOIN runs r ON r.id = u.run_id AND r.owner_id = u.owner_id AND r.agent_id = u.agent_id
      WHERE u.owner_id = ? AND u.agent_id = ? AND r.thread_id = ? AND u.purpose = 'chat'
        AND u.input_tokens > ? AND julianday(u.occurred_at) >= julianday(?) - 1
      ORDER BY u.input_tokens DESC LIMIT 1`,
    )
    .get(scope["ownerId"], scope["agentId"], kept.threadId, kept.promptTokens, kept.sentAt) as
    | Fields
    | undefined;
  if (call === undefined) return null;
  const segment = database
    .prepare(
      `SELECT s.id, (SELECT max(position) FROM conversation_items WHERE segment_id = s.id) AS length
      FROM conversation_segments s
      JOIN runs r ON r.id = s.run_id AND r.owner_id = s.owner_id AND r.agent_id = s.agent_id
      WHERE s.owner_id = @ownerId AND s.agent_id = @agentId AND r.thread_id = @threadId
        AND julianday(s.created_at) <= julianday(@sentAt)
        AND julianday(s.created_at) >= julianday(@sentAt) - 1
      ORDER BY length DESC, s.created_at DESC LIMIT 1`,
    )
    .get({
      ownerId: scope["ownerId"],
      agentId: scope["agentId"],
      threadId: kept.threadId,
      sentAt: call["occurred_at"],
    }) as Fields | undefined;
  return segment === undefined || segment["length"] === null
    ? null
    : {
        segmentId: String(segment["id"]),
        length: Number(segment["length"]),
        promptTokens: Number(call["input_tokens"]),
        sentAt: String(call["occurred_at"]),
      };
}

async function historyOf(
  database: ReturnType<typeof openReadOnlyDatabase>,
  scope: Fields,
  { segmentId, length }: Heaviest,
  open: (row: Fields) => Promise<unknown>,
): Promise<readonly unknown[]> {
  const rows = database
    .prepare(
      `WITH RECURSIVE chain(id, parent, parent_length, upto) AS (
        SELECT id, parent_segment_id, parent_length, ? FROM conversation_segments
        WHERE id = ? AND owner_id = ? AND agent_id = ?
        UNION ALL
        SELECT s.id, s.parent_segment_id, s.parent_length, min(c.upto, c.parent_length)
        FROM conversation_segments s JOIN chain c ON s.id = c.parent
      )
      SELECT p.* FROM chain c
      JOIN conversation_items i ON i.segment_id = c.id
        AND i.position > c.parent_length AND i.position <= c.upto
      JOIN run_payload_artifacts a ON a.owner_id = i.owner_id AND a.agent_id = i.agent_id
        AND a.run_id = i.message_run_id AND a.purpose = i.purpose AND a.operation_key = i.operation_key
      JOIN payloads p ON p.ref = a.payload_ref
      ORDER BY i.position`,
    )
    .all(length, segmentId, scope["ownerId"], scope["agentId"]) as Fields[];
  if (rows.length !== length) throw new Error("ASK_LAST_AGAIN_HISTORY_INCOMPLETE");
  const messages: unknown[] = [];
  for (const row of rows) messages.push(await open(row));
  return messages;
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
  readonly rest: Rest;
}): Promise<boolean> {
  const { configuration, secretDirectory, write, rest } = options;
  const { ownerId, agentId } = configuration;
  const database = openReadOnlyDatabase(
    path.join(configuration.stateRoot, "data", "product.sqlite"),
  );
  const keys = new RestrictedSecretFileSource(secretDirectory);
  const secrets = new RestrictedProviderSecretSource(secretDirectory);
  try {
    const kept = newestKept(database, { ownerId, agentId });
    if (kept === null || payloadOf(kept.payload) === null) {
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
    const open = async (row: Fields): Promise<unknown> => {
      const stored = payloadOf(row);
      if (stored === null) throw new Error("ASK_LAST_AGAIN_MESSAGE_GONE");
      return JSON.parse(
        new TextDecoder().decode(await protector.unprotect({ ownerId, agentId, payload: stored })),
      );
    };
    const request = parseCacheKeepaliveRequest(await open(kept.payload));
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
      const sent = async (context: Context): Promise<Caught> => {
        let caught: Caught | undefined;
        const stream = await modelRuntime.streamSimple(model, context, {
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
        return caught;
      };
      const talks: Talk[] = [{ name: "newest", ...kept, context: request.context }];
      const heaviest = heaviestLately(database, { ownerId, agentId }, kept);
      if (heaviest !== null)
        talks.push({
          name: "heaviest",
          ...heaviest,
          context: requestWithHistory(
            model,
            request.context,
            await historyOf(database, { ownerId, agentId }, heaviest, open),
          ),
        });
      let left = MOST_USD;
      let allAnswered = true;
      for (const { name: talk, promptTokens, sentAt, context } of talks) {
        const caught = await sent(context);
        write("made_of", {
          talk,
          model: kept.modelRef,
          sentAt,
          promptTokens,
          ...madeOf(caught.body),
        });
        const { input, output, cacheRead } = model.cost;
        const usdOf = (asks: number, readWhole: number) =>
          (promptTokens * (readWhole * input + (asks - readWhole) * cacheRead) +
            asks * USUAL_ANSWER_TOKENS * output) /
          1_000_000;
        const wayUsd = usdOf(ROUNDS, 1);
        const all = waysToAsk(caught.body);
        const affordable = wayUsd > 0 ? Math.floor(left / wayUsd) : 1;
        const ways = all.slice(0, affordable);
        left -= wayUsd * ways.length;
        write("ways", {
          talk,
          asked: ways.map(([name]) => name),
          bytes: Object.fromEntries(ways.map(([name, body]) => [name, bytes(body)])),
          tooDear: all.slice(ways.length).map(([name]) => name),
          aboutUsd: Number((wayUsd * ways.length).toFixed(3)),
        });
        const sessions = new Map(ways.map(([name]) => [name, randomUUID()]));
        const ask = async (way: string, body: ChatBody, round: number, restedMs: number) => {
          const answer = await answered(caught, body, sessions.get(way) ?? way).catch(() => ({
            status: null,
          }));
          write("asked", { talk, way, round, restedMs, ...answer });
          allAnswered &&= answer["status"] === 200;
        };
        for (let round = 1; round <= ROUNDS; round += 1)
          for (const [name, body] of ways) await ask(name, body, round, 0);
        if (talk !== talks.at(-1)?.name) continue;
        const restedWays = ways.filter(([name]) => RESTED_WAYS.includes(name));
        const restedUsd = usdOf(restedWays.length * RESTED_ROUNDS, 0);
        if (restedUsd > left) {
          write("too_dear_after_a_rest", { talk, aboutUsd: Number(restedUsd.toFixed(3)) });
          continue;
        }
        for (let round = 1; round <= RESTED_ROUNDS; round += 1)
          for (const [name, body] of restedWays) {
            await rest(REST_MS);
            await ask(name, body, round, REST_MS);
          }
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
  rest: Rest = sleep,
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
      rest,
    });
    return answered ? 0 : 1;
  } catch (error) {
    write("failed", { code: stableErrorCode(error) });
    return 1;
  }
}
