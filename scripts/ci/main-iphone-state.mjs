import { spawnSync } from "node:child_process";
import { SUITE_STATE_BRANCH as STATE_BRANCH } from "../check-incident-runs.mjs";

export { STATE_BRANCH };
const ROUNDS_KEPT = 200;
const RUNS_KEPT = 5000;
const DAY_MS = 24 * 3600 * 1000;
export const FLAKY_KEPT_MS = 30 * DAY_MS;
export const FLAKY_WINDOW_MS = 7 * DAY_MS;

export function emptyState() {
  return {
    version: 1,
    rounds: [],
    seconds: {},
    broken: [],
    flaky: [],
    incidents: [],
    reverts: [],
    settledRuns: [],
    current: null,
    audits: [],
    audit: null,
    audited: {},
  };
}

export function checkedState(value) {
  const lists = ["rounds", "broken", "flaky", "incidents", "reverts", "settledRuns"];
  if (
    value?.version !== 1 ||
    lists.some((name) => !Array.isArray(value[name])) ||
    typeof value.seconds !== "object"
  )
    throw new Error("MAIN_IPHONE_STATE_INVALID");
  return { audits: [], audit: null, audited: {}, ...value };
}

export function trimmedState(state, now) {
  return {
    ...state,
    rounds: state.rounds.slice(-ROUNDS_KEPT),
    settledRuns: state.settledRuns.slice(-RUNS_KEPT),
    flaky: state.flaky.filter((entry) => now - Date.parse(entry.at) <= FLAKY_KEPT_MS),
  };
}

export function recentFlaky(state, unit, now) {
  return state.flaky.filter(
    (entry) => entry.unit === unit && now - Date.parse(entry.at) <= FLAKY_WINDOW_MS,
  );
}

const TRIES = 6;

export const stateFile = (rehearsedOn) =>
  rehearsedOn ? `${encodeURIComponent(rehearsedOn)}.json` : "state.json";

export function createStateStore({
  cwd = process.cwd(),
  remote = "origin",
  branch = process.env.MAIN_IPHONE_STATE_BRANCH || STATE_BRANCH,
  file = stateFile(process.env.MAIN_IPHONE_REHEARSAL),
  empty = emptyState,
  check = checkedState,
  message = "main iPhone suite state",
} = {}) {
  const reference = `refs/program-state/${branch}`;
  const git = (args, { allowFail = false, input } = {}) => {
    const result = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      input,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_AUTHOR_NAME: "himawari-main-iphone",
        GIT_AUTHOR_EMAIL: "main-iphone@users.noreply.github.com",
        GIT_COMMITTER_NAME: "himawari-main-iphone",
        GIT_COMMITTER_EMAIL: "main-iphone@users.noreply.github.com",
      },
    });
    if (allowFail) return result;
    if (result.status !== 0)
      throw new Error(`MAIN_IPHONE_GIT_FAILED ${args[0]} ${result.stderr.trim().slice(0, 300)}`);
    return result.stdout.trim();
  };
  const store = {
    load() {
      const fetched = git(
        ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:${reference}`],
        { allowFail: true },
      );
      if (fetched.status !== 0) {
        if (!/couldn't find remote ref/u.test(fetched.stderr))
          throw new Error(`MAIN_IPHONE_STATE_FETCH ${fetched.stderr.trim().slice(0, 300)}`);
        return { state: empty(), parent: null };
      }
      const parent = git(["rev-parse", reference]);
      const written = git(["ls-tree", parent, "--", file]) !== "";
      return {
        state: written ? check(JSON.parse(git(["show", `${parent}:${file}`]))) : empty(),
        parent,
      };
    },
    save(state, parent) {
      const blob = git(["hash-object", "-w", "--stdin"], {
        input: `${JSON.stringify(check(state), null, 2)}\n`,
      });
      const others = parent
        ? git(["ls-tree", parent])
            .split("\n")
            .filter((line) => line && !line.endsWith(`\t${file}`))
        : [];
      const tree = git(["mktree"], {
        input: [...others, `100644 blob ${blob}\t${file}`, ""].join("\n"),
      });
      const commit = git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message]);
      git(["push", "--quiet", remote, `${commit}:refs/heads/${branch}`]);
      return commit;
    },
    change(edit) {
      for (let tried = 1; ; tried += 1) {
        const { state, parent } = store.load();
        const next = edit(state);
        if (next === state) return state;
        try {
          store.save(next, parent);
          return next;
        } catch (error) {
          if (tried === TRIES) throw error;
        }
      }
    },
  };
  return store;
}
