import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" });
const MINUTE = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
});
const PLACEHOLDER = /\[(密码|验证码|证件号|银行卡 尾号\d{4})#[a-z]{8}\]/gu;
const KEY_PLACEHOLDER = "[密钥]";
const KINDS = { 密码: "password", 验证码: "verification-code", 证件号: "identity-number" };
const WHERE = {
  user: "owner-side",
  assistant: "assistant",
  tool: "tool-result",
  system: "memory",
};
const FOLLOWING_UTTERANCES = 3;
const PLAIN_WORD_LIMIT = 24;
const REQUEST_URL = "https://model.invalid/v1/chat/completions";
const RULE_SOURCES = "packages/sensitive-capture/src";
const EGRESS_SOURCE = "packages/application/src/services/model-egress.ts";

export async function rulesFromSources(sources, built, promptCatalogUrl) {
  const written = path.join(built, "rules");
  mkdirSync(written, { recursive: true, mode: 0o700 });
  const place = (from, to, rewrite = (code) => code) =>
    writeFileSync(to, rewrite(stripTypeScriptTypes(readFileSync(from, "utf8"))));
  for (const name of readdirSync(path.join(sources, RULE_SOURCES)))
    if (name.endsWith(".ts"))
      place(path.join(sources, RULE_SOURCES, name), path.join(written, name.replace(/ts$/u, "js")));
  writeFileSync(path.join(built, "package.json"), '{"type":"module"}');
  const egress = path.join(built, "model-egress.js");
  place(path.join(sources, EGRESS_SOURCE), egress, (code) =>
    code
      .replaceAll('"@himawari-agent/sensitive-capture"', '"./rules/index.js"')
      .replaceAll('"@himawari-agent/prompt-catalog"', JSON.stringify(promptCatalogUrl)),
  );
  return (await import(pathToFileURL(egress).href)).ModelEgress;
}

function strings(value) {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(strings);
}

function parsed(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function spokenText(message) {
  const calls = (message?.tool_calls ?? []).map((call) => parsed(call.function.arguments));
  return strings([message?.content ?? "", calls]).join("\n");
}

function occurrences(text, value) {
  return text.split(value).length - 1;
}

function requestMessage(stored) {
  const content = Array.isArray(stored?.content)
    ? stored.content
    : [{ type: "text", text: String(stored?.content ?? stored?.summary ?? "") }];
  const text = content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
  if (stored?.role === "toolResult") return { role: "tool", content: text };
  if (stored?.role !== "assistant") return { role: "user", content: text };
  const calls = content.filter((block) => block?.type === "toolCall");
  return {
    role: "assistant",
    content: text,
    ...(calls.length === 0
      ? {}
      : {
          tool_calls: calls.map((call) => ({
            type: "function",
            function: { name: "tool", arguments: JSON.stringify(call.arguments ?? {}) },
          })),
        }),
  };
}

function whenSaid(stored, recordedAt) {
  const said = stored?.timestamp;
  return Number.isSafeInteger(said) && said > 0 ? new Date(said).toISOString() : recordedAt;
}

function egressRunner(ModelEgress, scope, passwordsSeen) {
  const key = randomBytes(32);
  const passwords = new Set();
  const egress = new ModelEgress({
    key: async () => key,
    sign: (secret, message) => createHmac("sha256", secret).update(message).digest(),
    ...(passwordsSeen === undefined ? {} : { passwordsSeen: async () => passwordsSeen.values }),
    report: (_context, sightings) => {
      for (const { category, fingerprint } of sightings)
        if (category === "password") passwords.add(fingerprint);
    },
  });
  return {
    passwords,
    exchange: () =>
      egress.exchange({ ...scope, threadId: null, source: "chat", purpose: "masking-gap" }),
  };
}

function recallingRunner(ModelEgress, scope) {
  const seen = { values: new Set() };
  const runner = egressRunner(ModelEgress, scope, seen);
  return {
    ...runner,
    recall: () => {
      seen.values = new Set(runner.passwords);
    },
  };
}

async function masked(exchange, messages) {
  let sent;
  const send = exchange.wrapFetch(async (_url, init) => {
    sent = JSON.parse(init.body);
    return undefined;
  });
  try {
    await send(REQUEST_URL, { method: "POST", body: JSON.stringify({ messages }) });
  } catch (error) {
    if (error?.code === "MODEL_EGRESS_REFUSED") return undefined;
    throw error;
  }
  return sent.messages;
}

async function maskedOneByOne(exchangeFor, messages) {
  const results = [];
  for (const message of messages) {
    const exchange = exchangeFor();
    const [result] = (await masked(exchange, [message])) ?? [];
    results.push({ message: result, table: exchange.table });
  }
  return results;
}

function placeholders(text) {
  return new Set([...text.matchAll(PLACEHOLDER)].map(([placeholder]) => placeholder));
}

function kindOf(placeholder) {
  const label = placeholder.slice(1, placeholder.indexOf("#"));
  return KINDS[label] ?? "bank-card";
}

class Tally {
  #rows = new Map();
  add(fields, value) {
    const name = JSON.stringify(fields);
    const row = this.#rows.get(name) ?? { fields, spots: 0, values: new Set() };
    row.spots += 1;
    if (value !== undefined) row.values.add(value);
    this.#rows.set(name, row);
  }
  rows() {
    return [...this.#rows.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, { fields, spots, values }]) => ({ ...fields, spots, distinct: values.size }));
  }
}

export async function findMaskingGap({ before, now, answers, scope, threads, memories, spoken }) {
  const gaps = new Tally();
  const elsewhere = new Tally();
  const covered = new Tally();
  const suspects = new Tally();
  const refused = { before: 0, now: 0 };
  const leaked = new Set();
  const old = egressRunner(before, scope);
  const first = recallingRunner(now, scope);
  const prepared = [];
  const conversations = [
    ...threads.map((items) => ({ items, together: true })),
    { items: memories, together: false },
  ].filter(({ items }) => items.length > 0);
  for (const { items, together } of conversations) {
    const messages = items.map(({ message }) => message);
    const alone = await maskedOneByOne(first.exchange, messages);
    const sendable = messages.map((message, index) =>
      alone[index].message === undefined ? { role: message.role, content: "" } : message,
    );
    refused.now += alone.filter(({ message }) => message === undefined).length;
    const inOrder = together ? await masked(first.exchange(), sendable) : undefined;
    prepared.push({ items, messages, sendable, alone, inOrder, together });
  }
  first.recall();
  for (const { items, messages, sendable, alone, inOrder, together } of prepared) {
    const recalling = first.exchange();
    let final;
    let tables;
    if (together) {
      final = await masked(recalling, sendable);
      if (final === undefined) throw new Error("MASKING_GAP_REFUSED_TOGETHER");
      tables = messages.map(() => recalling.table);
    } else {
      const single = await maskedOneByOne(first.exchange, sendable);
      final = single.map(({ message }) => message);
      tables = single.map(({ table }) => table);
    }
    const oldTogether = old.exchange();
    const wasSent = await maskedOneByOne(together ? () => oldTogether : old.exchange, messages);
    const wasAlone = await maskedOneByOne(old.exchange, messages);
    const nowSeen = new Set();
    for (const [index, item] of items.entries()) {
      const day = DAY.format(new Date(item.at));
      const where =
        messages[index].tool_calls === undefined ? WHERE[messages[index].role] : "tool-call";
      const after = spokenText(final[index]);
      if (wasSent[index].message === undefined) {
        refused.before += 1;
        continue;
      }
      const then = spokenText(wasSent[index].message);
      const thenAlone = spokenText(wasAlone[index].message);
      const keys = occurrences(after, KEY_PLACEHOLDER) - occurrences(then, KEY_PLACEHOLDER);
      if (keys > 0) gaps.add({ day, where, kind: "machine-secret", how: "same-text" });
      const aloneText = spokenText(alone[index].message);
      const orderText = inOrder === undefined ? "" : spokenText(inOrder[index]);
      for (const placeholder of placeholders(after)) {
        const value = tables[index].get(placeholder);
        if (value === undefined) continue;
        const kind = kindOf(placeholder);
        const kept = occurrences(after, value);
        const shape = answers.isSecretShaped(value) ? "password-like" : "other";
        const how = [
          [occurrences(aloneText, value) === kept, "same-text"],
          [inOrder !== undefined && nowSeen.has(value), "said-again"],
          [inOrder !== undefined && occurrences(orderText, value) === kept, "two-messages"],
          [true, together ? "before-or-away-from-label" : "said-again"],
        ].find(([matches]) => matches)[1];
        if (occurrences(orderText, value) === kept) nowSeen.add(value);
        if (occurrences(then, value) > kept) {
          gaps.add({ day, where, kind, how, shape }, value);
          leaked.add(`${kind}\u0000${value}`);
        } else {
          covered.add({ day, where, kind, shape }, value);
          if (occurrences(thenAlone, value) > kept)
            elsewhere.add({ day, where, kind, shape }, value);
        }
      }
    }
  }
  const labels = await suspectsIn({ spoken, answers, exchange: first.exchange });
  for (const { fields, value } of labels) suspects.add(fields, value);
  return {
    gaps: gaps.rows(),
    elsewhere: elsewhere.rows(),
    covered: covered.rows(),
    suspects: suspects.rows(),
    totals: {
      threads: threads.length,
      messages: threads.reduce((sum, items) => sum + items.length, 0),
      memories: memories.length,
      spoken: spoken.reduce((sum, items) => sum + items.length, 0),
      refusedBefore: refused.before,
      refusedNow: refused.now,
      distinctLeaked: leaked.size,
    },
  };
}

async function suspectsIn({ spoken, answers, exchange }) {
  const found = [];
  for (const items of spoken) {
    const messages = items.map(({ role, text }) => ({ role, content: text }));
    const result = await masked(exchange(), messages);
    if (result === undefined) continue;
    for (const [index, { role, text, at }] of items.entries()) {
      const said = text.trim();
      if (role !== "user" || said.length === 0 || result[index].content !== text) continue;
      const day = DAY.format(new Date(at));
      const time = MINUTE.format(new Date(at));
      const shape = answers.isSecretShaped(said) ? "password-like" : "other";
      const later = items.slice(index + 1, index + 1 + FOLLOWING_UTTERANCES);
      const earlier = items.slice(Math.max(0, index - 2), index);
      if (
        answers.isShortSecretAnswer(said) &&
        later.some((next) => answers.mentionsPassword(next.text))
      )
        found.push({ fields: { day, time, how: "sent-before-label", shape }, value: said });
      else if (
        [...said].length <= PLAIN_WORD_LIMIT &&
        earlier.some((previous) => answers.endsWithOpenPasswordLabel(previous.text.trimEnd()))
      )
        found.push({ fields: { day, time, how: "plain-word-after-label", shape }, value: said });
    }
  }
  return found;
}

function grouped(rows, thread) {
  const groups = new Map();
  for (const row of rows) {
    const name = thread(row);
    groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  return [...groups.values()];
}

export async function readConversations({ database, scope, protector, payloadOf }) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const counts = { unavailable: 0, unreadable: 0 };
  const all = (sql) => database.prepare(sql).all(scope.ownerId, scope.agentId);
  const payload = database.prepare(
    `SELECT ref, classification, content_type, storage_kind, ciphertext, encryption_algorithm,
      key_ref, encryption_metadata_json, content_digest, created_at, lifecycle_state
    FROM payloads WHERE ref = ? AND owner_id = ? AND agent_id = ?`,
  );
  const text = async (ref) => {
    const row = payload.get(ref, scope.ownerId, scope.agentId);
    const record = row === undefined ? null : payloadOf(row);
    if (record === null) {
      counts.unavailable += 1;
      return undefined;
    }
    try {
      return decoder.decode(await protector.unprotect({ ...scope, payload: record }));
    } catch {
      counts.unreadable += 1;
      return undefined;
    }
  };
  const read = async (rows, item) => {
    const items = [];
    for (const row of rows) {
      const content = await text(row.ref);
      if (content !== undefined) items.push(item(row, content));
    }
    return items;
  };
  const history = all(
    `SELECT r.thread_id AS thread, a.run_id AS run, a.payload_ref AS ref, a.created_at AS at
    FROM run_payload_artifacts a JOIN runs r ON r.id = a.run_id
    WHERE a.owner_id = ? AND a.agent_id = ? AND a.purpose = 'runtime_history'
      AND a.operation_key LIKE 'message:%'
    ORDER BY a.created_at, a.history_sequence, a.rowid`,
  );
  const spokenRows = all(
    `SELECT thread_id AS thread, run_id AS run, role, internal, content_ref AS ref,
      committed_at AS at
    FROM thread_messages WHERE owner_id = ? AND agent_id = ? ORDER BY thread_id, sequence`,
  );
  const memoryRows = all(
    `SELECT content_ref AS ref, updated_at AS at FROM memory_records
    WHERE owner_id = ? AND agent_id = ? ORDER BY updated_at`,
  );
  const recorded = new Set(history.map(({ run }) => run));
  const role = (row) => (row.role === "owner" ? "user" : "assistant");
  const sent = [
    ...history.map((row) => ({ ...row, recorded: true })),
    ...spokenRows.filter(({ run }) => run === null || !recorded.has(run)),
  ];
  const threads = [];
  for (const rows of grouped(sent, ({ thread }) => thread)) {
    const items = await read(rows, (row, content) => {
      if (row.recorded !== true) return { at: row.at, message: { role: role(row), content } };
      const stored = parsed(content);
      return { at: whenSaid(stored, row.at), message: requestMessage(stored) };
    });
    threads.push(items.sort((left, right) => Date.parse(left.at) - Date.parse(right.at)));
  }
  const spoken = [];
  const said = spokenRows.filter(({ internal }) => internal !== 1);
  for (const rows of grouped(said, ({ thread }) => thread))
    spoken.push(
      await read(rows, (row, content) => ({ at: row.at, role: role(row), text: content })),
    );
  const memories = await read(memoryRows, (row, content) => ({
    at: row.at,
    message: { role: "system", content: strings(parsed(content)).join("\n") },
  }));
  return { threads, spoken, memories, counts };
}

export function report(result, counts, write) {
  const line = (name, value) => write(`OPS_MASKGAP_${name} ${JSON.stringify(value)}`);
  line("READ", { ...result.totals, ...counts });
  for (const row of result.gaps) line("LEAKED", row);
  for (const row of result.elsewhere) line("ELSEWHERE", row);
  for (const row of result.suspects) line("SUSPECT", row);
  for (const row of result.covered) line("COVERED", row);
}

async function main([modules, sources, built, configPath, secretDirectory]) {
  const load = (file) => import(pathToFileURL(path.join(modules, "@himawari-agent", file)).href);
  const catalog = path.join(modules, "@himawari-agent/prompt-catalog/dist/index.js");
  const platform = await load("platform-node/dist/index.js");
  const { payloadOf } = await load("admin-cli/dist/run-trace-export.js");
  const { ModelEgress } = await load("application/dist/index.js");
  const answers = await load("sensitive-capture/dist/index.js");
  const before = await rulesFromSources(sources, built, pathToFileURL(catalog).href);
  const configuration = await new platform.JsonFileConfigurationPort(configPath).load();
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const [payloadKey] = configuration.secretReferences.filter(
    ({ purpose }) => purpose === "payload-encryption",
  );
  const protector = new platform.EnvelopePayloadProtector({
    keys: new platform.RestrictedSecretFileSource(secretDirectory),
    activeKey: { keyRef: payloadKey.ref, kekVersion: payloadKey.version, dekVersion: "dek-v1" },
  });
  const database = new DatabaseSync(path.join(configuration.stateRoot, "data", "product.sqlite"), {
    readOnly: true,
  });
  try {
    const { counts, ...read } = await readConversations({ database, scope, protector, payloadOf });
    const result = await findMaskingGap({ before, now: ModelEgress, answers, scope, ...read });
    report(result, counts, (text) => process.stdout.write(`${text}\n`));
  } finally {
    database.close();
  }
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
)
  main(process.argv.slice(2)).catch((error) => {
    const code = [error?.code, error?.message].find((text) => /^[A-Z][A-Z0-9_]{2,63}$/u.test(text));
    process.stdout.write(`OPS_MASKGAP_FAILED ${code ?? "UNEXPECTED"}\n`);
    process.exitCode = 1;
  });
