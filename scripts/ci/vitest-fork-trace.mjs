import childProcess from "node:child_process";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const directory = process.env.HIMAWARI_VITEST_EXIT_TRACE;

if (directory) {
  const original = childProcess.fork;
  childProcess.fork = function tracedFork(...args) {
    const child = original.apply(this, args);
    child.once("exit", (code, signal) => {
      try {
        appendFileSync(
          path.join(directory, "forks.jsonl"),
          `${JSON.stringify({ pid: child.pid, code, signal, at: new Date().toISOString() })}\n`,
        );
      } catch {}
    });
    return child;
  };
  syncBuiltinESMExports();
}
