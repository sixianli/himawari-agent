import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { afterAll, describe, expect, it } from "vitest";

const HOOK = pathToFileURL(join(process.cwd(), "scripts/ci/ts-load-register.mjs")).href;
const directory = mkdtempSync(join(tmpdir(), "type-stripping-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, "package.json"), '{"type":"module"}\n');
const source = ["export const a0: number = 0;"];
for (let index = 1; index < 6000; index += 1)
  source.push(`export const a${index}: number = a${index - 1} + ${index};`);
writeFileSync(join(directory, "big.ts"), `${source.join("\n")}\n`);
const loadBig = `import(${JSON.stringify(pathToFileURL(join(directory, "big.ts")).href)}).then((m) => console.log("loaded", Object.keys(m).length), (e) => console.log(e.code, e.message.slice(0, 40)))`;
const squeezed = ["--no-warnings", "--wasm-max-mem-pages=40"];

describe("type stripping does not depend on Node's WebAssembly type stripper", () => {
  it("reproduces I-261207-g48n: when the stripper's WebAssembly memory cannot grow, Node reports ERR_INTERNAL_ASSERTION unreachable", () => {
    const run = spawnSync(process.execPath, [...squeezed, "-e", loadBig], { encoding: "utf8" });
    expect(run.stdout).toContain("ERR_INTERNAL_ASSERTION unreachable");
  });

  it("loads the same file through the hook without touching the stripper", () => {
    const run = spawnSync(process.execPath, [...squeezed, "--import", HOOK, "-e", loadBig], {
      encoding: "utf8",
    });
    expect(run.stdout).toContain("loaded 6000");
  });

  it("reaches worker threads started by a test, which is how the failing runs loaded TypeScript", async () => {
    writeFileSync(join(directory, "enum.ts"), "export enum Color { Red = 1 }\n");
    writeFileSync(
      join(directory, "worker.mjs"),
      'import { parentPort } from "node:worker_threads";\nimport("./enum.ts").then((m) => parentPort.postMessage("loaded " + m.Color.Red), (e) => parentPort.postMessage(String(e.code)));\n',
    );
    const worker = new Worker(join(directory, "worker.mjs"));
    const message = await new Promise((done, fail) => {
      worker.once("message", done);
      worker.once("error", fail);
    });
    await worker.terminate();
    expect(message).toBe("loaded 1");
  });

  it("finds the .ts source behind a .js import, which only the build writes out", async () => {
    writeFileSync(join(directory, "written.ts"), "export const written: number = 7;\n");
    writeFileSync(join(directory, "importer.ts"), 'export { written } from "./written.js";\n');
    writeFileSync(join(directory, "broken.ts"), 'export { absent } from "./absent.js";\n');
    const load = (name) =>
      `import(${JSON.stringify(pathToFileURL(join(directory, name)).href)}).then((m) => console.log("loaded", m.written), (e) => console.log(e.code))`;
    const run = (name, ...options) =>
      spawnSync(process.execPath, ["--no-warnings", ...options, "-e", load(name)], {
        encoding: "utf8",
      }).stdout;
    expect(run("importer.ts")).toContain("ERR_MODULE_NOT_FOUND");
    expect(run("importer.ts", "--import", HOOK)).toContain("loaded 7");
    expect(run("broken.ts", "--import", HOOK)).toContain("ERR_MODULE_NOT_FOUND");
  });

  it("is what makes an enum load: without the hook Node's stripper refuses it", () => {
    const run = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `import(${JSON.stringify(pathToFileURL(join(directory, "enum.ts")).href)}).catch((e) => console.log(e.code))`,
      ],
      { encoding: "utf8" },
    );
    expect(run.stdout).toContain("ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
  });
});
