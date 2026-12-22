import path from "node:path";
import { parse } from "yaml";

const IMPORT =
  /^(?:import|export)\s(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']|^\}\s+from\s+["']([^"']+)["']/gmu;
const RUNS_NODE = /(?:^|[\s;&|(])node\s+((?!node_modules\/)(?:[\w.-]+\/)*[\w.-]+\.mjs)\b/gu;
const INSTALLS = /\bnpm (?:ci|install)\b/u;

export function packagesImportedBy(file, read, seen = new Set()) {
  const name = path.posix.normalize(file);
  if (seen.has(name)) return [];
  seen.add(name);
  const source = read(name);
  if (source === undefined) return [];
  const found = [];
  for (const match of source.matchAll(IMPORT)) {
    const imported = match[1] ?? match[2];
    if (imported.startsWith("node:")) continue;
    if (!imported.startsWith(".")) {
      found.push([name, imported]);
      continue;
    }
    for (const trail of packagesImportedBy(
      path.posix.join(path.posix.dirname(name), imported),
      read,
      seen,
    ))
      found.push([name, ...trail]);
  }
  return found;
}

export function validateJobPackages(workflows, read) {
  for (const [file, text] of Object.entries(workflows))
    for (const [id, job] of Object.entries(parse(text)?.jobs ?? {}))
      for (const step of job.steps ?? []) {
        const run = String(step.run ?? "");
        if (INSTALLS.test(run)) break;
        for (const [, script] of run.matchAll(RUNS_NODE)) {
          const [trail] = packagesImportedBy(script, read);
          if (trail)
            throw new Error(
              `JOB_RUNS_WITHOUT_PACKAGES ${file}/${id} runs ${script} before npm ci, but ${trail.join(" -> ")} is an npm package; install it first or stop importing it`,
            );
        }
      }
}
