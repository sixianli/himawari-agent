import { readFileSync } from "node:fs";

const TYPESCRIPT_MODULE = "module-typescript";
const SQLITE_WORKER = new URL(
  "../../packages/persistence-sqlite/src/sqlite-worker.ts",
  import.meta.url,
).href;
const bundledSqliteWorker = process.env.HIMAWARI_TEST_SQLITE_WORKER;

export async function load(url, context, nextLoad) {
  if (bundledSqliteWorker && url === SQLITE_WORKER)
    return {
      format: "module",
      shortCircuit: true,
      source: readFileSync(bundledSqliteWorker, "utf8"),
    };
  const loaded = await nextLoad(url, context);
  if (loaded.format !== TYPESCRIPT_MODULE || loaded.source == null) return loaded;
  const { transformSync } = await import("rolldown/experimental");
  const result = transformSync(new URL(url).pathname, String(loaded.source), {
    lang: "ts",
    sourcemap: true,
  });
  if (result.errors?.length) throw new SyntaxError(result.errors[0].message);
  const map = result.map ? Buffer.from(JSON.stringify(result.map)).toString("base64") : "";
  const tail = map ? `\n//# sourceMappingURL=data:application/json;base64,${map}\n` : "";
  return { ...loaded, format: "module", source: `${result.code}${tail}` };
}
