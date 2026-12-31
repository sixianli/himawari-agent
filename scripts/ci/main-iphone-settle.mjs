import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CHANGES_DIRECTORY,
  NO_CHANGE,
} from "../../clients/apple/scripts/changelog-fragment-files.mjs";
import { INCIDENT_DIRECTORY, INCIDENT_LIST, readIncidentsAt } from "../check-incident-gates.mjs";
import { addIncident, jstDate } from "../new-incident.mjs";
import { getJson, gh } from "./main-green.mjs";
import {
  concludeRound,
  gitIn,
  isDocumentation,
  mergesBetween,
  revertsByProgram,
} from "./main-iphone.mjs";
import { resultsOf, running, usesMac } from "./main-iphone-round.mjs";
import { createStateStore, recentFlaky, trimmedState } from "./main-iphone-state.mjs";
import { queueLabel } from "./merge-queue.mjs";

const SUITE_GATE = "`.github/workflows/main-iphone.yml`";
const SUITE_RUNNER = "`scripts/ci/iphone-suite.mjs`";
const FLAKY_LIMIT = 2;
const IDENTITY = {
  name: "himawari-main-iphone",
  email: "main-iphone@users.noreply.github.com",
};
const LISTED = 6;
const REVERT_PATIENCE_MS = 3 * 3600 * 1000;

export function readable(unit) {
  if (unit === "scroll") return "滚动测速";
  if (unit === "build") return "编译 App 和 UI 测试";
  if (unit === "e2e:*") return "端到端那一步的整体检查";
  return `\`${unit.slice(unit.indexOf("/") + 1)}\``;
}

export function readableList(units) {
  const shown = units.slice(0, LISTED).map(readable).join("、");
  return units.length > LISTED ? `${shown} 等 ${units.length} 条` : shown;
}

export function groupByCulprit(broken) {
  const groups = new Map();
  for (const entry of broken) {
    if (!entry.culprit) continue;
    const group = groups.get(entry.culprit.sha) ?? { merge: entry.culprit, units: [] };
    group.units.push(entry.unit);
    groups.set(entry.culprit.sha, group);
  }
  return [...groups.values()];
}

export function whyNotReverted({ merge, later, reverts }) {
  if (!merge.pull) return "这次合并不是从 PR 来的";
  if (reverts.includes(merge.pull)) return "它自己就是一次自动撤回，再撤会来回打转";
  if (!revertsByProgram(merge.files))
    return "它连着 App 以外的东西一起改，撤掉可能和已经上线的服务器对不上";
  const touchedAgain = later.find((other) =>
    other.files.some((file) => !isDocumentation(file) && merge.files.includes(file)),
  );
  if (touchedAgain)
    return `在它之后 ${touchedAgain.pull ? `#${touchedAgain.pull}` : touchedAgain.sha.slice(0, 9)} 又改过同样的文件，可能已经在修`;
  return null;
}

export function commitIn({ root, base, branch, prepare }) {
  const git = gitIn(root);
  const directory = mkdtempSync(path.join(tmpdir(), "main-iphone-"));
  try {
    git(["worktree", "add", "--quiet", "--detach", directory, base]);
    const inside = gitIn(directory);
    const message = prepare(directory, inside);
    if (message === null) return null;
    const file = `${directory}.message`;
    writeFileSync(file, message);
    inside(["add", "-A"]);
    inside([
      "-c",
      `user.name=${IDENTITY.name}`,
      "-c",
      `user.email=${IDENTITY.email}`,
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--quiet",
      "--cleanup=verbatim",
      "-F",
      file,
    ]);
    rmSync(file, { force: true });
    const sha = inside(["rev-parse", "HEAD"]);
    git(["branch", "--force", branch, sha]);
    return sha;
  } finally {
    git(["worktree", "remove", "--force", directory], { allowFail: true });
    rmSync(directory, { recursive: true, force: true });
  }
}

export function fillIncident(root, id, changes) {
  const file = path.join(root, INCIDENT_DIRECTORY, `${id}.md`);
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const cells = lines
    .at(-1)
    .split("|")
    .map((cell) => cell.trim())
    .slice(1, -1);
  const [name, date, symptom, cause, count, gate, state] = cells;
  const row = { cause, gate, state, ...changes };
  lines[lines.length - 1] =
    `| ${name} | ${date} | ${symptom} | ${row.cause} | ${count} | ${row.gate} | ${row.state} |`;
  writeFileSync(file, `${lines.join("\n")}\n`);
}

const INCIDENT_RECORDS = [/^docs\/incidents\//u, /^docs\/incidents-and-gates\.md$/u];
const INCIDENT_CELLS = 9;
const GATE_CELL = 6;
const isIncidentRecord = (file) => INCIDENT_RECORDS.some((pattern) => pattern.test(file));

function repointLostGates({ directory, git, gone, pull }) {
  const records = git(["ls-files", "--", INCIDENT_LIST, INCIDENT_DIRECTORY]).split("\n");
  for (const file of records.filter((name) => name.endsWith(".md"))) {
    const full = path.join(directory, file);
    const text = readFileSync(full, "utf8");
    const lines = text.split("\n").map((line) => {
      const cells = line.split("|");
      if (cells.length !== INCIDENT_CELLS) return line;
      const lost = gone.filter((name) => cells[GATE_CELL].includes(`\`${name}\``));
      if (lost.length === 0) return line;
      for (const name of lost)
        cells[GATE_CELL] = cells[GATE_CELL].replaceAll(
          `\`${name}\``,
          `${name}（随 #${pull} 撤回）`,
        );
      cells[GATE_CELL] =
        `${cells[GATE_CELL].trimEnd()}；#${pull} 重新合入前先由 ${SUITE_RUNNER} 跑的整套测试看着 `;
      return cells.join("|");
    });
    const next = lines.join("\n");
    if (next !== text) writeFileSync(full, next);
  }
}

export function prepareRevert({ merge, units, runUrl, now }) {
  return (directory, git) => {
    const reverted = git(["revert", "--no-commit", "-m", "1", merge.sha], { allowFail: true });
    const conflicts = git(["diff", "--name-only", "--diff-filter=U", "-z"])
      .split("\0")
      .filter(Boolean);
    if (conflicts.some((file) => !file.endsWith(".md"))) return null;
    if (reverted.status !== 0 && conflicts.length === 0) return null;
    for (const file of new Set([...merge.files.filter(isIncidentRecord), ...conflicts])) {
      const kept = git(["checkout", "HEAD", "--", file], { allowFail: true });
      if (kept.status !== 0) git(["rm", "--quiet", "--force", "--ignore-unmatch", "--", file]);
    }
    git(["revert", "--quit"], { allowFail: true });
    const gone = merge.files.filter((file) => !existsSync(path.join(directory, file)));
    repointLostGates({ directory, git, gone, pull: merge.pull });
    const symptom = `合并 #${merge.pull} 后整套 iPhone 测试变红，重跑两次仍红：${readableList(units)}`;
    const id = addIncident(symptom, { root: directory, now });
    fillIncident(directory, id, {
      cause: `程序逐个合并重编重跑定位到 #${merge.pull}（${merge.sha.slice(0, 9)}），前一个合并上这几条都过；具体哪一行由那个 PR 的线程查，运行 ${runUrl}`,
      gate: `${SUITE_GATE} 在合并后跑整套测试，这次就是它抓到并撤回的`,
      state: "已落门槛",
    });
    writeFileSync(
      path.join(directory, CHANGES_DIRECTORY, `${jstDate(now)}-revert-${merge.pull}.txt`),
      `${NO_CHANGE}\n`,
    );
    return `revert(apple): 撤回 #${merge.pull}，它合进 main 后整套 iPhone 测试变红

变红的测试：${units.join("、")}
程序在新机器上重跑两次仍红，再从上次全绿逐个合并重编重跑，定位到 ${merge.sha}。
代码和说明它的文档一起退回合并前，事故记录留着。测试：${runUrl}

Incident: ${id}
Layer-0-tests: none
`;
  };
}

export function prepareIncident({ symptom, cause, now, ids }) {
  return (directory) => {
    const id = addIncident(symptom, { root: directory, now });
    fillIncident(directory, id, { cause });
    ids.push(id);
    return `docs(incidents): 自动登记 ${id}

${symptom}
${cause}

Incident: ${id}
Layer-0-tests: none
`;
  };
}

export const revertDescription = ({ merge, units, runUrl }) =>
  `#${merge.pull} 合进 main 后，整套 iPhone 测试里这些没过：${readableList(units)}。\n\n程序在新机器上重跑两次仍红，再从上次全绿逐个合并重编重跑，定位到 ${merge.sha}；前一个合并上这几条都过。运行：${runUrl}\n\n这个 PR 由 \`scripts/ci/main-iphone-settle.mjs\` 自动开（ADR 0373 决定 3），代码和说明它的文档一起退回合并前，事故记录留着。原 PR 的线程修好后重新开 PR。\n\n## 当一遍用户\n\n看不见变化：只把 #${merge.pull} 退回去，画面回到它合进来之前、已经在用的样子。`;

export const revertComment = ({ units, revert, runUrl }) =>
  `这个 PR 合进 main 后，整套 iPhone 测试变红：${readableList(units)}。程序在新机器上重跑两次仍红，并确认前一个合并上这几条都过（${runUrl}）。

已经自动撤回，见 #${revert}。请做这个 PR 的线程修好后重新开一个 PR：把撤回的改动找回来，在本 PR 里新增或改到的那条界面测试上确认通过，再加 \`${queueLabel}\` 标签。`;

export const fixComment = ({ units, why, runUrl }) =>
  `这个 PR 合进 main 后，整套 iPhone 测试变红：${readableList(units)}。程序在新机器上重跑两次仍红，并确认前一个合并上这几条都过（${runUrl}）。

没有自动撤回：${why}。请做这个 PR 的线程现在就修，修之前每天早上的包不会取这个版本。`;

export const stuckComment = (revert) =>
  `这个 PR 的自动撤回 #${revert} 开出 3 小时还没合进去，整套 iPhone 测试一直红着。请做这个 PR 的线程处理：看 #${revert} 卡在哪项检查，修好让它合进去，或者直接把原来的问题修掉并关闭它。`;

const UNCAUSED = [
  [
    "red-on-the-last-green-too",
    "变红，但不是哪次合并弄坏的",
    "拿上次全绿的提交重编重跑也红，像是机器、日期或外部条件变了",
  ],
  ["no-suspect", "变红，但上次全绿以来没有合并碰到它会用的代码", "还没找到原因"],
];

export function roundIncident(findings, runUrl) {
  const described = findings.map(
    ({ units, symptom }) => `${units.length} 条${symptom}（${readableList(units)}）`,
  );
  const causes = [...new Set(findings.map(({ cause }) => cause))];
  return {
    symptom: `整套 iPhone 测试里 ${described.join("；")}`,
    cause: `${causes.join("；")}；运行 ${runUrl}`,
    details: findings.flatMap(({ units }) => units.map((unit) => `- ${readable(unit)}`)).join("\n"),
  };
}

export async function settleRound({ state, plan, result, now, run, actions }) {
  const at = new Date(now).toISOString();
  const errors = [];
  const attempt = async (what, go) => {
    try {
      return await go();
    } catch (error) {
      errors.push(`${what}: ${error.message}`);
      return null;
    }
  };
  const next = {
    ...state,
    seconds: { ...state.seconds, ...result.seconds },
    broken: (result.state === "green" ? [] : state.broken)
      .filter((entry) => !result.fixed.includes(entry.unit))
      .map((entry) => ({ ...entry })),
    flaky: [
      ...state.flaky,
      ...result.flaky.map((unit) => ({ unit, at, sha: plan.head, run: run.url })),
    ],
    incidents: [...state.incidents],
    reverts: [...state.reverts],
    settledRuns: [...state.settledRuns, run.id],
  };

  const useless = [];
  for (const entry of next.broken.filter((each) => result.red.includes(each.unit) && each.revert)) {
    const revert = await attempt(`看 #${entry.revert} 合没合`, () =>
      actions.revertState(entry.revert, plan.head),
    );
    if (revert === "in-this-round") useless.push(entry);
    if (revert === "waiting" && !entry.nagged && now - Date.parse(entry.at) > REVERT_PATIENCE_MS) {
      const nagged = await attempt(`催 #${entry.revert}`, () =>
        actions.comment(entry.pull, stuckComment(entry.revert)),
      );
      if (nagged) entry.nagged = true;
    }
  }
  next.broken = next.broken.filter((entry) => !useless.includes(entry));

  for (const { merge, units } of groupByCulprit(result.broken)) {
    const later = actions.mergesSince(plan.head);
    let why = whyNotReverted({ merge, later, reverts: next.reverts });
    let revert = null;
    if (!why) {
      revert = await attempt(`撤回 #${merge.pull}`, () =>
        actions.revert({ merge, units, runUrl: run.url }),
      );
      if (revert) next.reverts.push(revert);
      else why = "自动撤回和后来的改动有冲突，或者撤回 PR 没开成";
    }
    if (merge.pull)
      await attempt(`通知 #${merge.pull}`, () =>
        actions.comment(
          merge.pull,
          revert
            ? revertComment({ units, revert, runUrl: run.url })
            : fixComment({ units, why, runUrl: run.url }),
        ),
      );
    for (const unit of units)
      next.broken.push({ unit, at, culprit: merge.sha, pull: merge.pull, revert, why });
  }

  const unregistered = async (units) => {
    const wanted = [];
    for (const unit of units) {
      const earlier = next.incidents.filter((entry) => entry.unit === unit).at(-1);
      const settled =
        !earlier || (await attempt(`看事故 ${earlier.id}`, () => actions.incidentClosed(earlier)));
      if (settled) wanted.push(unit);
    }
    return wanted;
  };
  const findings = [];
  for (const [why, symptom, cause] of UNCAUSED) {
    const units = result.broken
      .filter((entry) => !entry.culprit && entry.why === why)
      .map((entry) => entry.unit);
    for (const unit of units)
      next.broken.push({ unit, at, culprit: null, pull: null, revert: null, why });
    findings.push({ units: await unregistered(units), symptom, cause });
  }
  const unsteady = result.flaky.filter(
    (unit) => recentFlaky(next, unit, now).length >= FLAKY_LIMIT,
  );
  findings.push({
    units: await unregistered(unsteady),
    symptom: `一周内 ${FLAKY_LIMIT} 次以上在新机器上重跑就过`,
    cause: `时好时坏，待查；前几次运行：${[...new Set(unsteady.flatMap((unit) => recentFlaky(state, unit, now).map((entry) => entry.run)))].join("、")}`,
  });
  const toRegister = findings.filter(({ units }) => units.length > 0);
  if (toRegister.length > 0) {
    const units = toRegister.flatMap((finding) => finding.units);
    const opened = await attempt(`登记事故 ${readableList(units)}`, () =>
      actions.incident(roundIncident(toRegister, run.url)),
    );
    if (opened) for (const unit of units) next.incidents.push({ unit, at, ...opened });
  }
  next.rounds = [
    ...state.rounds,
    {
      sha: plan.head,
      base: plan.base,
      state: result.state,
      at,
      run: run.url,
      startedAt: run.startedAt,
      units: plan.units.length,
      red: result.red.map((unit) => {
        const entry = next.broken.find((each) => each.unit === unit);
        return {
          unit,
          pull: entry?.pull ?? null,
          culprit: entry?.culprit ?? null,
          revert: entry?.revert ?? null,
        };
      }),
      flaky: result.flaky,
      unrun: result.unrun.length,
    },
  ];
  return { next: trimmedState(next, now), errors, useless };
}

export function roundSummary({ plan, result, next, errors, useless, minutes }) {
  const words = { green: "全绿", red: "有没过的", undecided: "没跑完，没有结论" };
  const text = [
    `### 整套 iPhone 测试：${words[result.state]}`,
    `提交 \`${plan.head.slice(0, 9)}\`，${plan.units.length} 条，用时 ${minutes} 分钟${plan.base ? `，上次全绿 \`${plan.base.slice(0, 9)}\`` : ""}。`,
  ];
  if (plan.units.length === 0) text.push("上次全绿以来没有碰到 App 和端到端会用的代码，不用再跑。");
  for (const unit of result.red) {
    const entry = next.broken.find((each) => each.unit === unit);
    const located = result.broken.find((each) => each.unit === unit);
    const from = entry?.pull ? `，#${entry.pull} 弄坏的` : "";
    const then = entry?.revert ? `，撤回在 #${entry.revert}` : entry?.why ? `，${entry.why}` : "";
    const unlocated =
      located?.why === "claimed"
        ? `，${result.claim} 已经认领这次运行，不再重跑和定位，下一轮接着测最新的 main`
        : `，这次没定位出来（${located?.why ?? "未知"}），下一轮再找`;
    text.push(`- 没过：${readable(unit)}${from}${then}${entry ? "" : unlocated}`);
  }
  for (const unit of result.flaky) text.push(`- 时好时坏：${readable(unit)}，在新机器上重跑就过了`);
  for (const entry of useless)
    text.push(`- 撤回 #${entry.revert} 合进去以后 ${readable(entry.unit)} 仍红，下一轮重新定位`);
  if (result.unrun.length > 0) text.push(`- 没有结果的：${readableList(result.unrun)}`);
  for (const error of errors) text.push(`- 程序没做成：${error}`);
  return text.join("\n");
}

export function liveActions({
  root,
  repo,
  now,
  signature = "由 `scripts/ci/main-iphone-settle.mjs` 自动登记（ADR 0373 决定 3）；一轮不管几条没过，只开这一个 PR。",
}) {
  const git = gitIn(root);
  const main = () => {
    git(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    return git(["rev-parse", "refs/remotes/origin/main"]);
  };
  const latest = main();
  const post = async (endpoint, body) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "main-iphone-post-")), "body.json");
    writeFileSync(file, JSON.stringify(body));
    return JSON.parse(await gh(["api", "-X", "POST", endpoint, "--input", file]));
  };
  const openPull = async (branch, title, body) => {
    git(["push", "--quiet", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
    const pull = await post(`repos/${repo}/pulls`, { title, body, head: branch, base: "main" });
    await post(`repos/${repo}/issues/${pull.number}/labels`, { labels: [queueLabel] });
    return pull.number;
  };
  return {
    mergesSince: (head) => mergesBetween(head, latest, git),
    async revertState(number, head) {
      const pull = await getJson(`repos/${repo}/pulls/${number}`);
      if (pull.merged_at)
        return git(["merge-base", "--is-ancestor", pull.merge_commit_sha, head], {
          allowFail: true,
        }).status === 0
          ? "in-this-round"
          : "merged-later";
      return pull.state === "open" ? "waiting" : "closed";
    },
    async revert({ merge, units, runUrl }) {
      const branch = `main-iphone/revert-${merge.pull}-${merge.sha.slice(0, 9)}`;
      const sha = commitIn({
        root,
        base: latest,
        branch,
        prepare: prepareRevert({ merge, units, runUrl, now }),
      });
      if (!sha) return null;
      return openPull(
        branch,
        `revert(apple): 撤回 #${merge.pull}，它合进 main 后整套 iPhone 测试变红`,
        revertDescription({ merge, units, runUrl }),
      );
    },
    comment: (number, body) => post(`repos/${repo}/issues/${number}/comments`, { body }),
    async incident({ symptom, cause, details }) {
      const ids = [];
      const branch = `main-iphone/incident-${now.getTime()}-${Math.abs(hash(symptom))}`;
      commitIn({
        root,
        base: latest,
        branch,
        prepare: prepareIncident({ symptom, cause, now, ids }),
      });
      const pull = await openPull(
        branch,
        `docs(incidents): 自动登记 ${ids[0]}`,
        [symptom, cause, ...(details ? [details] : []), signature].join("\n\n"),
      );
      return { id: ids[0], pull };
    },
    async incidentClosed({ id, pull }) {
      const known = readIncidentsAt(root, "refs/remotes/origin/main").incidents.find(
        (entry) => entry.id === id,
      );
      if (known) return known.state === "已落门槛";
      const registering = await getJson(`repos/${repo}/pulls/${pull}`);
      return registering.state === "closed" && !registering.merged_at;
    },
  };
}

const hash = (text) =>
  [...text].reduce((value, letter) => (value * 31 + letter.codePointAt(0)) | 0, 7);

export function rehearsedActions(log) {
  const say = (what) => async (first, second) => {
    log(`MAIN_IPHONE_REHEARSED ${what} ${JSON.stringify([first, second]).slice(0, 2000)}`);
    return null;
  };
  return {
    mergesSince: () => [],
    revertState: async () => "waiting",
    revert: say("revert"),
    comment: say("comment"),
    incident: say("incident"),
    incidentClosed: async () => false,
  };
}

export const settledOnTop = (settled) => (latest) => ({
  ...settled,
  settledRuns: [...new Set([...latest.settledRuns, ...settled.settledRuns])],
  current: latest.current?.id === settled.current?.id ? null : latest.current,
  audit: latest.audit,
  audits: latest.audits,
  audited: latest.audited,
});

async function main() {
  const real = process.env.GITHUB_REF === "refs/heads/main";
  const now = new Date();
  const root = process.cwd();
  const repo = process.env.GITHUB_REPOSITORY;
  const id = process.env.GITHUB_RUN_ID;
  const write = (text, mark) => {
    process.stdout.write(`${text}\n${mark}\n`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  };
  const store = createStateStore({ cwd: root });
  const { state } = store.load();
  const round = state.current;
  if (!round || !running(round).some((task) => !usesMac(task) && task.run === id)) {
    process.stdout.write("MAIN_IPHONE_SETTLE not-this-run\n");
    return;
  }
  const finished = resultsOf(round);
  const { plan } = finished;
  const run = {
    id,
    url: `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${id}`,
    startedAt: round.at,
  };
  const result = concludeRound(finished);
  const settled = await settleRound({
    state,
    plan,
    result,
    now: now.getTime(),
    run,
    actions: real
      ? liveActions({ root, repo, now })
      : rehearsedActions((line) => process.stdout.write(`${line}\n`)),
  });
  store.change(settledOnTop(settled.next));
  const minutes = Math.round((now.getTime() - Date.parse(run.startedAt)) / 60_000);
  const text = roundSummary({ plan, result, minutes, ...settled });
  write(text, `MAIN_IPHONE_ROUND ${result.state} minutes=${minutes}`);
  for (const unit of result.flaky)
    process.stdout.write(`::warning title=iPhone 测试时好时坏::${readable(unit)}\n`);
  process.exitCode = result.state === "green" && settled.errors.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
