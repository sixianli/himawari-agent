import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [modules, databasePath, configPath] = process.argv.slice(2);
const TIME_ZONE = "Asia/Tokyo";
const WITHOUT_OWNER_TEXT = new Set([
  "home",
  "proactive",
  "reviews",
  "stuck",
  "errands",
  "money",
  "failed",
  "ttft",
  "recall",
  "toolerror",
]);
const OPENED_FOR_EVERY_TARGET = new Set(["toolerror"]);
const START = [
  "home",
  "proactive",
  "errands",
  "jobs",
  "recall",
  "ttft",
  "money",
  "failed",
  "runs",
  "server",
  "app",
  "memory",
  "cache",
  "changes",
];

const load = (name, file) => import(pathToFileURL(path.join(modules, name, "dist", file)).href);
const say = (line) => process.stdout.write(`${line}\n`);

function routesIn(value, found = []) {
  if (Array.isArray(value)) for (const entry of value) routesIn(entry, found);
  else if (value && typeof value === "object") {
    if (typeof value.screen === "string" && "target" in value) found.push(value);
    else for (const entry of Object.values(value)) routesIn(entry, found);
  }
  return found;
}

const monthlyNotes = (blocks) =>
  blocks
    .filter((block) => block.kind === "card")
    .flatMap((block) => block.rows)
    .filter((entry) => entry.open?.screen !== "run" && entry.value !== null);

const config = JSON.parse(readFileSync(configPath, "utf8"));
const Database = createRequire(path.join(modules, "persistence-sqlite", "package.json"))(
  "better-sqlite3",
);
const database = new Database(databasePath, { readonly: true, fileMustExist: true });
database.pragma("query_only = ON");
const { SqliteDeveloperMetricsOperations } = await load(
  "persistence-sqlite",
  "sqlite-developer-metrics-operations.js",
);
const {
  BUILT_DEVELOPER_SCREENS,
  contextLimitsOf,
  evalRoundsReader,
  ProductionDeveloperControl,
  releaseHistoryReader,
} = await load("agent-service", "production-developer-control.js");
const { developerScreenSnapshotPayloadSchema } = await load("gateway-contracts", "index.js");
const operations = new SqliteDeveloperMetricsOperations(database, (code, message) => {
  throw Object.assign(new Error(message), { code });
});
const read = (operation) => async (input) => operations.execute(operation, input);
const timeZone = { current: () => TIME_ZONE };
const { cacheAlert, dailySpendBudgetMicros, developerJudgement } = config.runPolicy ?? {};
const control = new ProductionDeveloperControl({
  ownerId: config.ownerId,
  agentId: config.agentId,
  timeZone,
  metrics: {
    readFacts: read("developerMetrics.readFacts"),
    readRun: read("developerMetrics.readRun"),
    readMachine: read("developerMetrics.readMachine"),
  },
  releaseHistory: releaseHistoryReader(path.join(config.stateRoot, "releases"), timeZone),
  evalRounds: evalRoundsReader(path.join(config.stateRoot, "evals", "rounds.jsonl")),
  clock: { now: () => new Date().toISOString() },
  ...(cacheAlert === undefined ? {} : { cacheAlert }),
  ...(developerJudgement === undefined ? {} : { judgement: developerJudgement }),
  ...(dailySpendBudgetMicros === undefined ? {} : { dailySpendBudgetMicros }),
  contextLimits: contextLimitsOf(config.modelDescriptors ?? []),
  models: config.modelDescriptors ?? [],
});

const queue = START.map((screen) => ({ screen, target: null }));
const seen = new Set();
const opened = new Set();
const pageOf = ({ screen, target }) =>
  OPENED_FOR_EVERY_TARGET.has(screen) ? `${screen} ${target}` : screen;
let failed = 0;
while (queue.length > 0) {
  const route = queue.shift();
  if (opened.has(pageOf(route))) continue;
  opened.add(pageOf(route));
  seen.add(route.screen);
  const started = performance.now();
  try {
    const { payload } = await control.query({
      type: "developer.screen.read",
      payload: { screen: route.screen, target: route.target, from: null, to: null },
    });
    const elapsed = Math.round(performance.now() - started);
    developerScreenSnapshotPayloadSchema.parse(payload);
    const verdict = payload.blocks.find((block) => block.kind === "verdict");
    const page = OPENED_FOR_EVERY_TARGET.has(route.screen)
      ? ` page=${JSON.stringify(payload.title)}`
      : "";
    const words = WITHOUT_OWNER_TEXT.has(route.screen)
      ? `${page} title=${JSON.stringify(verdict?.title ?? null)} detail=${JSON.stringify(verdict?.detail ?? null)}`
      : "";
    say(
      `OPS_DEVPAGE ${route.screen} ms=${elapsed} blocks=${payload.blocks.length} judgement=${verdict?.judgement ?? "none"}${words}`,
    );
    for (const entry of route.screen === "money" ? monthlyNotes(payload.blocks) : [])
      say(
        `OPS_DEVPAGE_NOTE ${route.screen} ${JSON.stringify([entry.title, entry.value, entry.detail])}`,
      );
    queue.push(...routesIn(payload.blocks));
  } catch (error) {
    failed += 1;
    say(
      `OPS_DEVPAGE_FAILED ${route.screen} ${/^[A-Z][A-Z0-9_]*$/u.test(error?.code ?? "") ? error.code : error?.constructor?.name}`,
    );
  }
}
const unseen = [...BUILT_DEVELOPER_SCREENS].filter((screen) => !seen.has(screen)).sort();
say(
  `OPS_DEVPAGES opened=${opened.size - failed} failed=${failed} unseen=${unseen.join(",") || "none"}`,
);
database.close();
process.exitCode = failed ? 1 : 0;
