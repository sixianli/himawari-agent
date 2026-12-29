import { registerHooks } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TABLES = { v1: "contracts.ts", v2: "contracts-v2.ts", "thread-v3": "thread-contracts-v3.ts" };
const directory = path.resolve(process.argv[2]);

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.replace(/^(\.{1,2}\/.*)\.js$/u, "$1.ts"), context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    return Object.values(TABLES).some((file) => url.endsWith(`/${file}`))
      ? { ...loaded, source: `${loaded.source}\nexport { schemasByType };\n` }
      : loaded;
  },
});

const gateways = {};
for (const [gateway, file] of Object.entries(TABLES)) {
  const { schemasByType } = await import(pathToFileURL(path.join(directory, file)).href);
  gateways[gateway] = Object.fromEntries(
    Object.entries(schemasByType).map(([type, schema]) => {
      const { kind, payload } = schema.describe?.().properties ?? {};
      return [type, { kind: kind?.const, payload }];
    }),
  );
}
process.stdout.write(JSON.stringify(gateways));
