import { spawnSync } from "node:child_process";
import { appleScope, touchesAppleClient } from "./apple-scope.mjs";
import { allUnits, kindOf, reader, splitUnits, trackedAppleFiles } from "./iphone-suite.mjs";

const DOCUMENTATION = [/^docs\//u, /\.md$/u, /^\.agents\//u, /^\.claude\//u];
export const isDocumentation = (file) => DOCUMENTATION.some((pattern) => pattern.test(file));
const ONLY_THE_OWNER_CHANGES = "docs/product-vision.md";
const REVERTED_WITH_THE_APP = [/^clients\/apple\//u, /^test\/ios-e2e\//u, /^test\/tooling\//u];
const SUITE_ITSELF = [
  /^\.github\/workflows\/main-iphone\.yml$/u,
  /^scripts\/ci\/(?:iphone-suite|main-iphone(?:-[a-z]+)?)\.mjs$/u,
];
const MERGE_SUBJECT = /^Merge pull request #(\d+) from /u;

export function gitIn(cwd) {
  return (args, { allowFail = false } = {}) => {
    const result = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    if (allowFail) return result;
    if (result.status !== 0)
      throw new Error(`MAIN_IPHONE_GIT_FAILED ${args[0]} ${result.stderr.trim().slice(0, 300)}`);
    return result.stdout.trim();
  };
}

const lines = (text) => text.split("\n").filter(Boolean);

export function lastGreen(state, head, git) {
  return (
    state.rounds
      .filter((round) => round.state === "green")
      .map((round) => round.sha)
      .reverse()
      .find((sha) => isAncestor(sha, head, git)) ?? null
  );
}

const isAncestor = (older, newer, git) =>
  git(["merge-base", "--is-ancestor", older, newer], { allowFail: true }).status === 0;

export const changedFiles = (from, to, git) =>
  lines(git(["diff", "--name-only", "--no-renames", from, to]));

export const suiteItselfChanged = (files) =>
  files.some((file) => SUITE_ITSELF.some((pattern) => pattern.test(file)));

const lastExplainedRed = (state, head, git) => {
  const last = state.rounds.findLast((round) => ["green", "red"].includes(round.state));
  const explained = (unit) => state.broken.some((entry) => entry.unit === unit);
  return last?.state === "red" &&
    last.red.every(({ unit }) => explained(unit)) &&
    isAncestor(last.sha, head, git)
    ? last.sha
    : null;
};

export function onlyDocumentsSince(state, head, git) {
  const settled = lastExplainedRed(state, head, git) ?? lastGreen(state, head, git);
  return settled !== null && changedFiles(settled, head, git).every(isDocumentation);
}

export async function planRound({
  state,
  head,
  git,
  root,
  nightly = false,
  only = "",
  scope = appleScope,
}) {
  const touched = async (from) => {
    const files = from === null ? null : changedFiles(from, head, git);
    return files && suiteItselfChanged(files) ? { client: true, e2e: true } : await scope(files);
  };
  const explained = nightly ? null : lastExplainedRed(state, head, git);
  if (explained) {
    const { client, e2e } = await touched(explained);
    if (!client && !e2e) return null;
  }
  const base = lastGreen(state, head, git);
  const units = allUnits(trackedAppleFiles(root), reader(root), await touched(base)).filter(
    (unit) => unit.includes(only),
  );
  return {
    base,
    head,
    units,
    parts: splitUnits(units, state.seconds),
    known: state.broken.map((entry) => entry.unit),
  };
}

export function mergesBetween(base, head, git) {
  const range = base ? `${base}..${head}` : `${head}^1..${head}`;
  return lines(git(["rev-list", "--first-parent", "--reverse", range])).map((sha) => {
    const subject = git(["show", "-s", "--format=%s", sha]);
    return {
      sha,
      pull: Number(MERGE_SUBJECT.exec(subject)?.[1]) || null,
      files: lines(git(["diff", "--name-only", "--no-renames", `${sha}^1`, sha])),
    };
  });
}

export function suspectsFor(units, merges) {
  const onlyApp = units.every((unit) => kindOf(unit) !== "e2e");
  return merges.filter(({ files }) =>
    onlyApp ? touchesAppleClient(files) : files.some((file) => !isDocumentation(file)),
  );
}

export function revertsByProgram(files) {
  const code = files.filter((file) => !isDocumentation(file));
  return (
    code.length > 0 &&
    !files.includes(ONLY_THE_OWNER_CHANGES) &&
    code.every((file) => REVERTED_WITH_THE_APP.some((pattern) => pattern.test(file)))
  );
}

export class SearchPaused extends Error {}

export async function locateUnits({ units, base, merges, probe, timeLeft = () => true }) {
  const found = [];
  const give = (list, culprit, why, between = []) => {
    for (const unit of list) found.push({ unit, culprit, why, between });
  };
  if (merges.length === 0) {
    give(units, null, "no-suspect");
    return found;
  }
  if (base === null || !timeLeft()) {
    give(units, null, base === null ? "no-green-base" : "out-of-time", merges);
    return found;
  }
  const commitAt = (index) => (index < 0 ? base : merges[index].sha);
  const search = async (list, good, bad) => {
    if (list.length === 0) return;
    if (bad - good === 1) {
      const wavering = await probe(`${merges[bad].sha}~1`, list);
      give(
        list.filter((unit) => wavering.has(unit)),
        null,
        "comes-and-goes",
        merges.slice(bad, bad + 1),
      );
      give(
        list.filter((unit) => !wavering.has(unit)),
        merges[bad],
        "located",
      );
      return;
    }
    if (!timeLeft()) {
      give(list, null, "out-of-time", merges.slice(good + 1, bad + 1));
      return;
    }
    const middle = Math.floor((good + bad) / 2);
    const red = await probe(commitAt(middle), list);
    await search(
      list.filter((unit) => red.has(unit)),
      good,
      middle,
    );
    await search(
      list.filter((unit) => !red.has(unit)),
      middle,
      bad,
    );
  };
  try {
    const redAtBase = await probe(base, units);
    give(
      units.filter((unit) => redAtBase.has(unit)),
      null,
      "red-on-the-last-green-too",
    );
    await search(
      units.filter((unit) => !redAtBase.has(unit)),
      -1,
      merges.length - 1,
    );
  } catch (error) {
    if (error instanceof SearchPaused) throw error;
    const settled = new Set(found.map((entry) => entry.unit));
    give(
      units.filter((unit) => !settled.has(unit)),
      null,
      `probe-failed: ${error.message}`,
      merges,
    );
  }
  return found;
}

export function concludeRound({ plan, parts, build = [], rerun = [], located, claim = "" }) {
  const known = new Set(plan.known);
  const last = new Map();
  const seconds = {};
  const unrun = [];
  for (const part of plan.parts) {
    const results = parts.get(part.name);
    if (!results) {
      unrun.push(...part.units);
      continue;
    }
    for (const result of results) {
      last.set(result.unit, result.state);
      if (result.state === "passed" && result.seconds) seconds[result.unit] = result.seconds;
    }
  }
  const flaky = new Set();
  for (const { unit, state } of [...build, ...rerun]) {
    if (state === "passed" && last.get(unit) === "failed") flaky.add(unit);
    last.set(unit, state);
  }
  const found = located?.found ?? [];
  const red = [...last].filter(([, state]) => state === "failed").map(([unit]) => unit);
  const broken = red.filter((unit) => !known.has(unit));
  const stillUnrun = [
    ...unrun.filter((unit) => !last.has(unit)),
    ...[...last].filter(([, state]) => state === "left").map(([unit]) => unit),
  ];
  return {
    state: red.length > 0 ? "red" : stillUnrun.length > 0 ? "undecided" : "green",
    red,
    broken: broken.map(
      (unit) =>
        found.find((entry) => entry.unit === unit) ?? {
          unit,
          culprit: null,
          why: claim ? "claimed" : "not-located",
          between: [],
        },
    ),
    fixed: plan.known.filter((unit) => ["passed", "absent"].includes(last.get(unit))),
    flaky: [...flaky].filter((unit) => !red.includes(unit)),
    unrun: stillUnrun,
    seconds,
    claim,
  };
}
