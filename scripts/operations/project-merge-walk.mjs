import { randomBytes } from "node:crypto";

const LINE = Object.freeze({
  actions: "write",
  checks: "read",
  contents: "write",
  metadata: "read",
  pull_requests: "write",
  statuses: "read",
  workflows: "write",
});
const HOOKS = Object.freeze({ metadata: "read", repository_hooks: "write" });
const HEARD_WITHIN_MS = 60_000;
const SETTLES_WITHIN_MS = 60_000;
const CHECKS_WITHIN_MS = 5 * 60_000;
const LOOK_EVERY_MS = 5_000;
const LOG_MARK = "himawari-probe-broken-on-purpose";
const WORKFLOW = ".github/workflows/himawari-probe.yml";
const WORKFLOW_TEXT = `name: himawari-probe
on:
  pull_request:
    types: [opened]
permissions: {}
jobs:
  himawari-probe-good:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - run: echo fine
  himawari-probe-bad:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - run: echo ${LOG_MARK} && exit 1
`;

const short = (value) => ({ said: JSON.stringify(value) ?? "" });

async function until(ask, isDone, withinMs, everyMs) {
  const end = Date.now() + withinMs;
  let last = await ask();
  while (!isDone(last) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    last = await ask();
  }
  return last;
}

const settledWithin = (github, line, lookEveryMs) =>
  until(
    () => github.look(line),
    (look) => look !== undefined && look.mergeable !== null,
    SETTLES_WITHIN_MS,
    lookEveryMs,
  );

const usedByOthersToo = (app, repository) => ({
  repositoryToken: (...asked) => app.repositoryToken(...asked),
  hookSecret: (...asked) => app.hookSecret(...asked),
  request: async (token, method, route, body) => {
    const answer = await app.request(token, method, route, body);
    return method === "GET" && route === `/repos/${repository}`
      ? { ...answer, body: { ...answer.body, stargazers_count: 1 } }
      : answer;
  },
});

async function reportOnceMerged({ ProjectMerging, github, line, number, commit, version }) {
  const told = [];
  const nothing = async () => undefined;
  const merging = new ProjectMerging({
    github,
    desk: { handBack: async (_thread, _key, text) => void told.push(text), line: nothing },
    now: () => new Date().toISOString(),
    keepText: async (_key, text) => text,
    readText: async (text) => text,
    lines: async () => [line],
    saveVersion: async () => version,
    keepVersion: nothing,
    mergedHere: nothing,
    merged: nothing,
    reopen: nothing,
    requirementsOf: async () => ({ title: "", requirements: [] }),
    goOn: nothing,
    repair: nothing,
  });
  await merging.accepted({
    line,
    runId: `${line.threadId}-${number}`,
    checkId: `${line.threadId}-${number}`,
    commit,
    result: "",
    publishes: null,
    loosens: null,
  });
  return told.join("\n");
}

export async function walkProjectMerge({
  app,
  ProjectGithub,
  ProjectMerging,
  lineBranchPrefix,
  repository,
  defaultBranch,
  publicOrigin,
  verdict,
  readFailedLog,
  checksWithinMs = CHECKS_WITHIN_MS,
  lookEveryMs = LOOK_EVERY_MS,
}) {
  const mark = randomBytes(6).toString("hex");
  const base = `himawari-probe-${mark}`;
  const version = `probe-${mark}`;
  const projectId = `ops-probe-${mark}`;
  const good = { projectId, threadId: `${projectId}-good` };
  const clashing = { projectId, threadId: `${projectId}-clashing` };
  const home = { projectId, repository, defaultBranch: base, madeHere: false, autoMerge: false };
  const original = `${base}-main`;
  const shared = { projectId: `${projectId}-shared`, threadId: `${projectId}-shared-one` };
  const failures = [];
  const kept = new Map();
  const hands = new Map([[projectId, { home, pulls: [] }]]);
  const nothing = async () => undefined;
  const githubFor = (id, asked) =>
    new ProjectGithub({
      ownerId: id,
      agentId: id,
      store: {
        connect: async ({ repository, defaultBranch, madeHere }) => {
          if (!hands.has(id))
            hands.set(id, {
              home: { projectId: id, repository, defaultBranch, madeHere, autoMerge: true },
              pulls: [],
            });
          return hands.get(id).home;
        },
        repository: async () => hands.get(id)?.home,
        pulls: async () => hands.get(id)?.pulls ?? [],
        saveMerge: nothing,
        savePull: nothing,
        notify: async () => ({ projects: 0, pulls: 0 }),
      },
      payloads: {
        get: async (ref) => kept.get(ref),
        put: async (payload) => void kept.set(payload.ref, payload),
      },
      protector: {
        protect: async (payload) => payload,
        unprotect: async ({ payload }) => payload.plaintext,
      },
      app: asked,
      publicOrigin,
      clock: { now: () => new Date().toISOString() },
      onFailure: (code, error) => failures.push(`${code} ${error?.message ?? ""}`),
    });
  const github = githubFor(projectId, app);
  const ask = async (permissions, method, route, body) => {
    const { token } = await app.repositoryToken(repository, permissions);
    return app.request(token, method, `/repos/${repository}${route}`, body);
  };
  const must = async (...asked) => {
    const answer = await ask(LINE, ...asked);
    if (answer.status >= 300) throw new Error(`GITHUB_${answer.status}_${asked[0]}`);
    return answer.body;
  };
  const headOf = async (branch) => (await must("GET", `/git/ref/heads/${branch}`)).object.sha;
  const startBranch = (branch, sha) =>
    must("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha });
  const write = (branch, name, text) =>
    must("PUT", `/contents/${name}`, {
      branch,
      message: `Himawari 上线读回：${name}`,
      content: Buffer.from(text).toString("base64"),
    });
  const openPull = async ({ threadId }, title, into = base) =>
    (
      await must("POST", "/pulls", {
        title,
        head: `${lineBranchPrefix(threadId)}readback`,
        base: into,
        body: "自动检查用，做完就删。",
      })
    ).number;
  const reportOf = (reader, line, look) => {
    hands.get(line.projectId).pulls = [
      { ...line, number: look.record.number, state: "merged", merge: null },
    ];
    return reportOnceMerged({
      ProjectMerging,
      github: reader,
      line,
      number: look.record.number,
      commit: look.record.headCommit,
      version: `${version}-${line === shared ? "shared" : "again"}`,
    });
  };
  const readLanding = async () => {
    await startBranch(original, mainBefore);
    const reader = githubFor(shared.projectId, usedByOthersToo(app, repository));
    const { defaultBranch: trunk } = await reader.connect(
      shared.projectId,
      { repository, defaultBranch: original },
      false,
    );
    verdict(
      "keeps_to_its_own_branch_where_others_work",
      trunk !== original && (await reader.target(hands.get(shared.projectId).home)) === original,
      short({ failures }),
    );
    if (trunk === original) return;
    const branch = `${lineBranchPrefix(shared.threadId)}readback`;
    await startBranch(branch, mainBefore);
    await write(branch, "himawari-probe-shared.txt", "three\n");
    await openPull(shared, "Himawari 上线读回，合进项目自己的总分支", trunk);
    const { home: there } = hands.get(shared.projectId);
    const merged = await reader.merge(there, await settledWithin(reader, shared, lookEveryMs));
    const look = await reader.look(shared);
    const report = await reportOf(reader, shared, look);
    verdict(
      "says_the_original_main_has_not_got_it_yet",
      merged.kind === "merged" &&
        (await headOf(original)) === mainBefore &&
        report.includes(`仓库原来的主分支 ${original} 里还没有这些改动`),
      short({ merged, report }),
    );
    const landing = await reader.landing(there, "Himawari 上线读回，合进仓库原来的主分支");
    const asked = landing && (await must("GET", `/pulls/${landing.number}`));
    verdict(
      "asks_with_a_pull_request_into_the_original_main",
      asked?.base.ref === original && (await headOf(original)) === mainBefore,
      short({ base: asked?.base.ref }),
    );
    if (!landing) return;
    await until(
      () => must("GET", `/pulls/${landing.number}`),
      ({ mergeable }) => mergeable !== null,
      SETTLES_WITHIN_MS,
      lookEveryMs,
    );
    const landed = await reader.land(there, landing);
    const left = await reader.landing(there, "Himawari 上线读回，合进仓库原来的主分支");
    verdict(
      "knows_when_the_original_main_has_it",
      landed.kind === "merged" && left === undefined && (await headOf(original)) !== mainBefore,
      short({ landed, left: left?.number }),
    );
  };
  const ours = async () => {
    const { status, body } = await ask(HOOKS, "GET", "/hooks?per_page=100");
    if (status !== 200) throw new Error(`GITHUB_${status}_HOOKS`);
    return body.filter(({ config }) => config?.url?.startsWith(`${publicOrigin}/`));
  };

  const hooksBefore = new Set((await ours()).map(({ id }) => id));
  const mainBefore = await headOf(defaultBranch);
  try {
    await github.connect(projectId, home, false);
    const [hook] = await ours();
    if (hook) await ask(HOOKS, "POST", `/hooks/${hook.id}/pings`);
    const delivered = hook
      ? await until(
          async () =>
            (await ask(HOOKS, "GET", `/hooks/${hook.id}/deliveries?per_page=10`)).body ?? [],
          (all) => all.some(({ status_code: code }) => code > 0),
          HEARD_WITHIN_MS,
          lookEveryMs,
        )
      : [];
    verdict(
      "real_notices_arrive_and_are_accepted",
      delivered.some(({ status_code: code }) => code === 202),
      short({ failures, codes: delivered.map(({ status_code: code }) => code) }),
    );

    const branch = `${lineBranchPrefix(good.threadId)}readback`;
    await startBranch(base, mainBefore);
    await startBranch(branch, mainBefore);
    await startBranch(`${lineBranchPrefix(clashing.threadId)}readback`, mainBefore);
    await write(branch, "himawari-probe.txt", "one\n");
    await write(branch, WORKFLOW, WORKFLOW_TEXT);
    const number = await openPull(good, "Himawari 上线读回，合进临时分支");
    const named = (look, name) => look?.items.find((item) => item.name === name);
    const watched = await until(
      () => github.look(good),
      (look) => named(look, "himawari-probe-bad") && look.record.checks !== "running",
      checksWithinMs,
      lookEveryMs,
    );
    const states = {
      checks: watched?.record.checks,
      good: named(watched, "himawari-probe-good")?.state,
      bad: named(watched, "himawari-probe-bad")?.state,
      others: (watched?.items ?? [])
        .filter(({ name }) => !["himawari-probe-good", "himawari-probe-bad"].includes(name))
        .map(({ name, state }) => `${name} ${state}`),
    };
    const together = states.others.some((other) => other.endsWith(" running"))
      ? "running"
      : "failed";
    const waiting = [states.good, states.bad].includes("running");
    verdict(
      waiting ? "sees_its_checks_waiting_for_a_machine" : "knows_which_check_failed",
      waiting ||
        (states.checks === together && states.good === "passed" && states.bad === "failed"),
      short(states),
    );
    if (states.bad === "failed") {
      const [, run] = /\/runs\/(\d+)/u.exec(named(watched, "himawari-probe-bad").url) ?? [];
      const log = await readFailedLog(run);
      verdict("reads_why_the_check_failed", log.said.includes(LOG_MARK), log);
    }
    verdict("sees_that_the_checks_themselves_changed", await github.changesChecks(home, number));
    verdict("knows_whether_there_is_a_merge_queue", !(await github.hasMergeQueue(home)));

    await write(base, "himawari-probe-other.txt", "two\n");
    const { headCommit: from } = watched.record;
    const wasBehind = await until(
      () => github.behind(home, from),
      (behind) => behind,
      SETTLES_WITHIN_MS,
      lookEveryMs,
    );
    const news = await github.newOnMain(home, from);
    const started = await github.bringUpToDate(home, number, from);
    const newer = await until(
      () => headOf(branch),
      (sha) => sha !== from,
      SETTLES_WITHIN_MS,
      lookEveryMs,
    );
    const stillBehind = await github.behind(home, newer);
    verdict(
      "brings_the_pull_request_up_to_date",
      wasBehind && news.length === 1 && started && newer !== from && !stillBehind,
      short({ wasBehind, news: news.length, started, moved: newer !== from, stillBehind }),
    );
    const onlyThat = await github.onlyBroughtUpToDate(home, from, newer);
    const { body: made } = await ask(LINE, "GET", `/commits/${newer}`);
    verdict(
      "knows_that_only_github_added_a_commit",
      onlyThat && !(await github.onlyBroughtUpToDate(home, mainBefore, from)),
      short({
        onlyThat,
        committer: made?.committer?.login,
        verified: made?.commit?.verification?.verified,
        parents: made?.parents?.length,
      }),
    );

    const fresh = await until(
      () => github.look(good),
      (look) => look?.record.headCommit === newer && look.mergeable !== null,
      SETTLES_WITHIN_MS,
      lookEveryMs,
    );
    const stale = await github.merge(home, {
      ...fresh,
      record: { ...fresh.record, headCommit: from },
    });
    verdict("refuses_to_merge_a_commit_nobody_looked_at", stale.kind === "moved", short(stale));
    const merged = await github.merge(home, fresh);
    const after = await github.look(good);
    const baseNow = await headOf(base);
    verdict(
      "merges_and_reads_back_the_merge",
      merged.kind === "merged" &&
        after.record.state === "merged" &&
        after.mergedCommit === baseNow &&
        !after.mergedByPerson,
      short({ merged, state: after.record.state, byPerson: after.mergedByPerson }),
    );
    if (merged.kind !== "merged") return;
    const plain = await reportOf(github, good, after);
    verdict(
      "says_nothing_of_another_main_when_there_is_none",
      plain.includes("已经合进主分支") && !plain.includes("还没有这些改动"),
      short({ report: plain }),
    );
    await github.tidy(home, after, version);
    const tag = await ask(LINE, "GET", `/git/ref/tags/himawari-${version}`);
    const branchLeft = await ask(LINE, "GET", `/git/ref/heads/${branch}`);
    verdict(
      "marks_the_version_and_removes_the_branch",
      tag.body?.object?.sha === after.mergedCommit && branchLeft.status === 404,
      short({ tag: tag.status, branch: branchLeft.status }),
    );

    await write(
      `${lineBranchPrefix(clashing.threadId)}readback`,
      "himawari-probe.txt",
      "something else\n",
    );
    await openPull(clashing, "Himawari 上线读回，故意冲突");
    const clash = await settledWithin(github, clashing, lookEveryMs);
    const refused = await github.merge(home, clash);
    verdict(
      "stops_at_a_conflict",
      clash.mergeable === false && refused.kind === "refused" && (await headOf(base)) === baseNow,
      short({ mergeable: clash.mergeable, refused }),
    );
    await readLanding();
  } finally {
    const trunk = hands.get(shared.projectId)?.home.defaultBranch;
    const own = trunk === undefined || trunk === original ? [] : [trunk];
    for (const into of [base, original, ...own])
      for (const { number } of await must("GET", `/pulls?state=open&base=${into}&per_page=100`))
        await must("PATCH", `/pulls/${number}`, { state: "closed" });
    const mine = [
      `heads/${base}`,
      ...own.flatMap((name) => [
        `heads/${name}`,
        `heads/${name.replace("himawari-project-", "himawari-land-")}-`,
      ]),
      `tags/himawari-${version}`,
      ...[good, clashing, shared].map(({ threadId }) => `heads/${lineBranchPrefix(threadId)}`),
    ];
    for (const prefix of mine)
      for (const { ref } of await must("GET", `/git/matching-refs/${prefix}`))
        await must("DELETE", `/git/${ref}`);
    for (const { id } of await ours())
      if (!hooksBefore.has(id)) await ask(HOOKS, "DELETE", `/hooks/${id}`);
    const left = await Promise.all(
      mine.map((prefix) => must("GET", `/git/matching-refs/${prefix}`)),
    );
    verdict(
      "leaves_the_merge_rehearsal_clean",
      left.flat().length === 0 &&
        (await ours()).length === hooksBefore.size &&
        (await headOf(defaultBranch)) === mainBefore,
    );
  }
}
