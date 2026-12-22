import { transformSync } from "rolldown/experimental";

const TYPESCRIPT_MODULE = "module-typescript";
const RELATIVE_JAVASCRIPT = /^\.{1,2}\/.*\.js$/u;

export async function resolve(specifier, context, nextResolve) {
  if (!RELATIVE_JAVASCRIPT.test(specifier) || !context.parentURL?.endsWith(".ts"))
    return nextResolve(specifier, context);
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return nextResolve(`${specifier.slice(0, -".js".length)}.ts`, context);
  }
}

export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (loaded.format !== TYPESCRIPT_MODULE || loaded.source == null) return loaded;
  const result = transformSync(new URL(url).pathname, String(loaded.source), {
    lang: "ts",
    sourcemap: true,
  });
  if (result.errors?.length) throw new SyntaxError(result.errors[0].message);
  const map = result.map ? Buffer.from(JSON.stringify(result.map)).toString("base64") : "";
  const tail = map ? `\n//# sourceMappingURL=data:application/json;base64,${map}\n` : "";
  return { ...loaded, format: "module", source: `${result.code}${tail}` };
}
