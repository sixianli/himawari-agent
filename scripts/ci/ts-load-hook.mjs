import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const TYPESCRIPT_MODULE = "module-typescript";
const SQLITE_WORKER = new URL(
  "../../packages/persistence-sqlite/src/sqlite-worker.ts",
  import.meta.url,
).href;
const bundledSqliteWorker = process.env.HIMAWARI_TEST_SQLITE_WORKER;
const RELATIVE_JAVASCRIPT = /^\.{1,2}\/.*\.js$/u;

export function resolve(specifier, context, nextResolve) {
  if (!RELATIVE_JAVASCRIPT.test(specifier) || !context.parentURL?.endsWith(".ts"))
    return nextResolve(specifier, context);
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return nextResolve(`${specifier.slice(0, -".js".length)}.ts`, context);
  }
}

export function load(url, context, nextLoad) {
  if (bundledSqliteWorker && url === SQLITE_WORKER)
    return {
      format: "module",
      shortCircuit: true,
      source: readFileSync(bundledSqliteWorker, "utf8"),
    };
  const loaded = nextLoad(url, context);
  if (loaded.format !== TYPESCRIPT_MODULE || loaded.source == null) return loaded;
  const { transformSync } = require("rolldown/experimental");
  const result = transformSync(new URL(url).pathname, String(loaded.source), {
    lang: "ts",
    sourcemap: true,
  });
  if (result.errors?.length) throw new SyntaxError(result.errors[0].message);
  const map = result.map ? Buffer.from(JSON.stringify(result.map)).toString("base64") : "";
  const tail = map ? `\n//# sourceMappingURL=data:application/json;base64,${map}\n` : "";
  return { ...loaded, format: "module", source: `${result.code}${tail}` };
}
