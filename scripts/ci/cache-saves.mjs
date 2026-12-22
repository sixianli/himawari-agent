import { parseDocument } from "yaml";

const actionOf = (step) => (typeof step?.uses === "string" ? step.uses.split("@")[0] : "");
const RUN_ONLY_KEY = /\$\{\{\s*github\.run_id\s*\}\}/u;
const NOT_ON_PULL_REQUEST = /github\.event_name\s*!=\s*'pull_request'/u;

const runsOnPullRequests = (workflow) => {
  const triggers = workflow?.on;
  if (typeof triggers === "string") return triggers === "pull_request";
  if (Array.isArray(triggers)) return triggers.includes("pull_request");
  return Boolean(triggers) && Object.hasOwn(triggers, "pull_request");
};

function savedWhenMissing(steps, index) {
  const save = steps[index];
  const restore = steps
    .slice(0, index)
    .find((step) => actionOf(step) === "actions/cache/restore" && step.with?.key === save.with.key);
  if (!restore) return "the job never tries to restore this key first";
  if (!restore.id) return "the restore step has no id, so nothing can tell whether it hit";
  const guard = `steps.${restore.id}.outputs.cache-hit != 'true'`;
  if (!String(save.if ?? "").includes(guard)) return `its if must include ${guard}`;
  return null;
}

export function cacheSaveProblems(workflows) {
  const problems = [];
  for (const [file, text] of Object.entries(workflows)) {
    const workflow = parseDocument(text, { uniqueKeys: true }).toJS();
    for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
      const steps = job.steps ?? [];
      for (const [index, step] of steps.entries()) {
        const where = `${file}/${id}`;
        if (actionOf(step) === "actions/cache") {
          problems.push(
            `${where}: use actions/cache/restore and actions/cache/save so the save can be guarded`,
          );
          continue;
        }
        if (actionOf(step) !== "actions/cache/save") continue;
        const key = String(step.with?.key ?? "");
        if (RUN_ONLY_KEY.test(key)) continue;
        const reason = savedWhenMissing(steps, index);
        if (reason) problems.push(`${where} saves ${key}: ${reason}`);
        if (runsOnPullRequests(workflow) && !NOT_ON_PULL_REQUEST.test(String(step.if ?? "")))
          problems.push(
            `${where} saves ${key}: every pull request would keep its own copy, so its if must include github.event_name != 'pull_request'`,
          );
      }
    }
  }
  return problems;
}

export function validateCacheSaves(workflows) {
  const problems = cacheSaveProblems(workflows);
  if (problems.length)
    throw new Error(
      `CACHE_ROOM_WASTED the repository shares 10 GB of cache and GitHub evicts the oldest entries first, reports other jobs still need included\n${problems.join("\n")}`,
    );
}
