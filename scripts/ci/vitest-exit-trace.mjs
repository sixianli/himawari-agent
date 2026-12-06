import { appendFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect } from "vitest";

const directory = process.env.HIMAWARI_VITEST_EXIT_TRACE;

if (directory) {
  const trace = path.join(directory, `${process.pid}.log`);
  const write = (line) => appendFileSync(trace, `${line}\n`);
  const installed = Symbol.for("himawari.vitest.exit-trace");
  if (!process[installed]) {
    process[installed] = true;
    process.on("exit", (code) => write(`exit ${code}`));
  }
  write(`boot ${expect.getState().testPath}`);
  beforeAll(() => write(`start ${expect.getState().testPath}`));
  afterAll(() => write(`done ${expect.getState().testPath}`));
}
