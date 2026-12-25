import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rolldown } from "rolldown";

export const bundledWorkerVariable = "HIMAWARI_TEST_SQLITE_WORKER";
export const sqliteWorker = new URL(
  "../../packages/persistence-sqlite/src/sqlite-worker.ts",
  import.meta.url,
);
const workspacePackage = "@himawari-agent/";

export async function bundleSqliteWorker(directory) {
  const file = path.join(directory, "sqlite-worker.mjs");
  const bundle = await rolldown({
    input: fileURLToPath(sqliteWorker),
    platform: "node",
    external: (id) => !/^[./]/u.test(id) && !id.startsWith(workspacePackage),
    resolve: { conditionNames: ["development", "node", "import"] },
  });
  try {
    const { output } = await bundle.generate({
      format: "esm",
      codeSplitting: false,
      sourcemap: "hidden",
      file,
    });
    const [chunk] = output;
    const map = `${file}.map`;
    writeFileSync(map, chunk.map.toString());
    writeFileSync(file, `${chunk.code}\n//# sourceMappingURL=${pathToFileURL(map).href}\n`);
  } finally {
    await bundle.close();
  }
  return file;
}

export default async function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), "himawari-sqlite-worker-"));
  process.env[bundledWorkerVariable] = await bundleSqliteWorker(directory);
  return () => {
    delete process.env[bundledWorkerVariable];
    rmSync(directory, { recursive: true, force: true });
  };
}
