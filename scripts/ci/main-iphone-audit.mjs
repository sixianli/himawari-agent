import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  auditSceneNames,
  DEMO_SCENES,
  nightlyShards,
  sceneReachIn,
  scenesByPull,
} from "./apple-audit-scenes.mjs";
import { appleInputFilter, touchesAppleClient } from "./apple-scope.mjs";
import { alreadyClaimed, marker } from "./main-claim.mjs";
import { getPages, gh } from "./main-green.mjs";
import { changedFiles, gitIn, mergesBetween } from "./main-iphone.mjs";
import { auditOutcome, running, SCROLL_UNIT, usesMac } from "./main-iphone-round.mjs";
import { createStateStore } from "./main-iphone-state.mjs";

const AUDITS_KEPT = 60;
const complete = ({ unrun }) => unrun.length === 0;

export function planAudit({ state, head, git, root, only = "", isInput }) {
  const last = state.audit ? null : state.audits.at(-1);
  if (last && complete(last)) {
    const files = changedFiles(last.sha, head, git);
    if (!touchesAppleClient(files, isInput ?? appleInputFilter({ root }))) return [];
  }
  const scenes = auditSceneNames(readFileSync(path.join(root, DEMO_SCENES), "utf8"));
  return nightlyShards(scenes.filter((scene) => scene.includes(only)).length);
}

export function newInAudit({ outcome, audits }) {
  const from = audits.findLastIndex(complete);
  const since = from < 0 ? [] : audits.slice(from);
  const told = (field) => new Set(since.flatMap((each) => each[field]));
  const scenes = told("scenes");
  return {
    base: since[0]?.sha ?? null,
    scenes: outcome.scenes.filter((scene) => !scenes.has(scene)),
    scroll: outcome.red.includes(SCROLL_UNIT) && !told("red").has(SCROLL_UNIT),
  };
}

export function auditOwners({ fresh, merges, reach }) {
  const pulls = merges
    .filter(({ pull, files }) => pull && touchesAppleClient(files))
    .map(({ pull, files }) => ({ number: pull, files }));
  const owned = scenesByPull({ scenes: fresh.scenes, pulls, reach });
  const told = pulls.filter(({ number }) => fresh.scroll || owned.has(number));
  return new Map(told.map(({ number }) => [number, owned.get(number) ?? []]));
}

const named = (scenes) => scenes.map((scene) => `\`${scene}\``).join("、");

export function auditComment({ round, fresh, scenes, runUrl }) {
  return [
    marker(round.id),
    `每晚的审计测了 main 的 \`${round.head.slice(0, 9)}\`，和上次测全的 \`${fresh.base.slice(0, 9)}\` 比，多了新问题（${runUrl}）。这个 PR 在两次之间合进 main。`,
    ...(scenes.length > 0
      ? [`无障碍审计里超出登记表、这个 PR 改到的页面：${named(scenes)}。`]
      : []),
    ...(fresh.scroll
      ? [
          "跑滚动测速那台 Mac 上没过（滚动掉帧，或者健康数据种类清单和苹果开发包对不上）：这期间改了苹果客户端的 PR 都收到了这条。",
        ]
      : []),
    "请做这个 PR 的线程认领：看运行日志里的失败原因，因页面改动多出的无障碍问题修页面，不调高登记表的数；查清与本 PR 无关时在这里说明。",
  ].join("\n\n");
}

export function auditSummary({ outcome, fresh, owners, minutes }) {
  const { red, unrun, scenes, unfinished } = outcome;
  const state = red.length > 0 ? "没过" : unrun.length > 0 ? "没测全" : "全过";
  return [
    `每晚的无障碍审计和滚动测速 \`${outcome.sha.slice(0, 9)}\`：${state}，从开跑到结束 ${minutes} 分钟。`,
    ...(scenes.length > 0 ? [`- 超出登记表的页面：${named(scenes)}`] : []),
    ...(fresh.scenes.length > 0 ? [`- 其中上次测全以后新出现的：${named(fresh.scenes)}`] : []),
    ...(red.length > 0 ? [`- 没过的份：${named(red)}`] : []),
    ...(unfinished.length > 0 ? [`- 没审完的页面：${named(unfinished)}`] : []),
    ...(unrun.length > 0 ? [`- 没有结果的：${named(unrun)}`] : []),
    ...(owners.size > 0
      ? [`- 已留言请这些 PR 认领：${[...owners.keys()].map((pull) => `#${pull}`).join("、")}`]
      : []),
  ].join("\n");
}

export const withoutAudit =
  ({ round, outcome, at, run }) =>
  (state) => ({
    ...state,
    settledRuns: [...new Set([...state.settledRuns, run])],
    ...(state.audit?.id === round.id
      ? { audit: null, audits: [...state.audits, { ...outcome, at }].slice(-AUDITS_KEPT) }
      : {}),
  });

async function tell({ repo, number, body, id }) {
  const comments = await getPages(
    `repos/${repo}/issues/${number}/comments?per_page=100`,
    (page) => page,
  );
  if (alreadyClaimed(comments, id)) return;
  await gh(["api", "-X", "POST", `repos/${repo}/issues/${number}/comments`, "-f", `body=${body}`]);
}

async function main() {
  const { env } = process;
  const root = process.cwd();
  const repo = env.GITHUB_REPOSITORY;
  const run = env.GITHUB_RUN_ID;
  const now = Date.now();
  const store = createStateStore({ cwd: root });
  const { state } = store.load();
  const round = state.audit;
  if (!round || !running(round).some((task) => !usesMac(task) && task.run === run)) {
    process.stdout.write("MAIN_IPHONE_AUDIT not-this-run\n");
    return;
  }
  const outcome = auditOutcome(round);
  const fresh = newInAudit({ outcome, audits: state.audits });
  const owners =
    fresh.base && (fresh.scenes.length > 0 || fresh.scroll)
      ? auditOwners({
          fresh,
          merges: mergesBetween(fresh.base, round.head, gitIn(root)),
          reach: sceneReachIn(root),
        })
      : new Map();
  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${run}`;
  for (const [number, scenes] of owners) {
    const body = auditComment({ round, fresh, scenes, runUrl });
    if (env.GITHUB_REF === "refs/heads/main") await tell({ repo, number, body, id: round.id });
    else process.stdout.write(`MAIN_IPHONE_REHEARSED comment #${number}\n${body}\n`);
  }
  store.change(withoutAudit({ round, outcome, at: new Date(now).toISOString(), run }));
  const minutes = Math.round((now - Date.parse(round.at)) / 60_000);
  const text = auditSummary({ outcome, fresh, owners, minutes });
  process.stdout.write(
    `${text}\nMAIN_IPHONE_AUDIT red=${outcome.red.length} unrun=${outcome.unrun.length} minutes=${minutes}\n`,
  );
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exitCode = outcome.red.length + outcome.unrun.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
