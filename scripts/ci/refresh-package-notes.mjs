import { pathToFileURL } from "node:url";
import { ascClient, findApp } from "../../clients/apple/scripts/asc-api.mjs";
import {
  BUNDLE_ID,
  readBuilds,
  rewriteWhatsNew,
} from "../../clients/apple/scripts/asc-build-state.mjs";
import { readableStatus, withNewStatus } from "./full-suite-status.mjs";
import { getJson } from "./main-green.mjs";
import { packagedCommit } from "./package-commit.mjs";
import { PACKAGE_WORKFLOW } from "./package-first.mjs";

const PACKAGES_KEPT_UP_TO_DATE = 5;
const CONCLUSIVE = new Set(["passed", "failed", "running"]);

export async function refreshNotes({ runs, commitOf, statusOf, rewrite }) {
  const lines = [];
  for (const run of runs) {
    const commit = await commitOf(run);
    const status = await statusOf(commit);
    if (!CONCLUSIVE.has(status.state)) {
      lines.push(`PACKAGE_NOTES_KEPT build=${run.run_number} ${status.state}`);
      continue;
    }
    const changed = await rewrite(run.run_number, (notes) => withNewStatus(status, notes));
    lines.push(
      `${changed > 0 ? "PACKAGE_NOTES_UPDATED" : "PACKAGE_NOTES_CURRENT"} build=${run.run_number} commit=${commit.slice(0, 9)} ${status.state}`,
    );
  }
  return lines;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const get = ascClient(process.env, "PACKAGE_NOTES_MISSING_KEYS");
  const app = await findApp(get, process.env.ASC_BUNDLE_ID ?? BUNDLE_ID);
  if (!app) throw new Error("PACKAGE_NOTES_NO_APP");
  const { workflow_runs: runs } = await getJson(
    `repos/${repo}/actions/workflows/${PACKAGE_WORKFLOW}/runs?branch=main&status=success&per_page=${PACKAGES_KEPT_UP_TO_DATE}`,
  );
  const lines = await refreshNotes({
    runs,
    commitOf: (run) => packagedCommit({ repo, run }),
    statusOf: (sha) => readableStatus({ repo, sha }),
    async rewrite(version, change) {
      const [build] = await readBuilds(get, app.id, `&filter[version]=${version}`);
      return build && !build.expired ? rewriteWhatsNew(get, build.id, change) : 0;
    },
  });
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
