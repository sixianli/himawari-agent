import { transformSync } from "rolldown/experimental";

const TYPESCRIPT_MODULE = "module-typescript";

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
