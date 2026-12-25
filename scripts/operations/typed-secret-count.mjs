import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readConversations } from "./masking-gap.mjs";

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" });
const RECENT_DAYS = 30;
const DAY_MILLISECONDS = 86_400_000;
const LEADING_TAG = /^<(?:reply|skill) [^\n]*\/>\n?/u;
const TRAILING_TAG = /(?:^|\n\n)<(?:file|place) [^\n]*\/>$/u;
const RULE_SOURCES = "packages/sensitive-capture/src";
const LENGTHS = [8, 12, 20, 40];

export async function typedRules(sources, built) {
  mkdirSync(built, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(built, "package.json"), '{"type":"module"}');
  for (const name of readdirSync(path.join(sources, RULE_SOURCES)))
    if (name.endsWith(".ts"))
      writeFileSync(
        path.join(built, name.replace(/ts$/u, "js")),
        stripTypeScriptTypes(readFileSync(path.join(sources, RULE_SOURCES, name), "utf8")),
      );
  return import(pathToFileURL(path.join(built, "typed-secret.js")).href);
}

export function typedWords(stored) {
  let text = stored;
  while (LEADING_TAG.test(text)) text = text.replace(LEADING_TAG, "");
  while (TRAILING_TAG.test(text)) text = text.replace(TRAILING_TAG, "");
  return text;
}

function looks(value) {
  return {
    longest: LENGTHS.find((limit) => value.length <= limit) ?? "more",
    digits: /\d/u.test(value),
    symbols: /[!@#$%^&*~+=?]/u.test(value),
    dots: /[./:]/u.test(value),
    dashes: /[-_]/u.test(value),
  };
}

function share(stopped, said) {
  return said === 0 ? 0 : Number(((stopped / said) * 100).toFixed(2));
}

export function countTypedSecrets({ spoken, typedSecret, now }) {
  const recentFrom = now - RECENT_DAYS * DAY_MILLISECONDS;
  const all = { said: 0, stopped: 0, whole: 0, inside: 0, wouldStopWithCard: 0 };
  const recent = { ...all };
  const rows = new Map();
  for (const { role, text, at } of spoken.flat()) {
    const words = typedWords(text);
    if (role !== "user" || words.trim().length === 0) continue;
    const spans = Date.parse(at) >= recentFrom ? [all, recent] : [all];
    const found = typedSecret(words);
    for (const span of spans) {
      span.said += 1;
      if (typedSecret(words, { cardWaiting: true }) !== undefined) span.wouldStopWithCard += 1;
      if (found === undefined) continue;
      span.stopped += 1;
      span[found.where] += 1;
    }
    if (found === undefined) continue;
    const fields = {
      day: DAY.format(new Date(at)),
      where: found.where,
      ...looks(found.value),
    };
    const name = JSON.stringify(fields);
    rows.set(name, { ...fields, count: (rows.get(name)?.count ?? 0) + 1 });
  }
  return {
    all: { ...all, percent: share(all.stopped, all.said) },
    recent: { days: RECENT_DAYS, ...recent, percent: share(recent.stopped, recent.said) },
    rows: [...rows.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, row]) => row),
  };
}

export function report(result, counts, write) {
  const line = (name, value) => write(`OPS_TYPED_${name} ${JSON.stringify(value)}`);
  line("ALL", { ...result.all, ...counts });
  line("RECENT", result.recent);
  for (const row of result.rows) line("STOP", row);
}

async function main([modules, sources, built, configPath, secretDirectory]) {
  const load = (file) => import(pathToFileURL(path.join(modules, "@himawari-agent", file)).href);
  const platform = await load("platform-node/dist/index.js");
  const { payloadOf } = await load("admin-cli/dist/run-trace-export.js");
  const { typedSecret } = await typedRules(sources, built);
  const configuration = await new platform.JsonFileConfigurationPort(configPath).load();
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
    const { counts, spoken } = await readConversations({
      database,
      scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
      protector,
      payloadOf,
    });
    const result = countTypedSecrets({ spoken, typedSecret, now: Date.now() });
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
    process.stdout.write(`OPS_TYPED_FAILED ${code ?? "UNEXPECTED"}\n`);
    process.exitCode = 1;
  });
