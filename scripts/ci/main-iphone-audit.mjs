import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  auditSceneNames,
  DEMO_SCENES,
  packScenes,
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
export const scenesIn = (git) => (sha) => {
  const { status, stdout } = git(["show", `${sha}:${DEMO_SCENES}`], { allowFail: true });
  return status === 0 ? auditSceneNames(stdout) : null;
};

export function planAudit({ state, head, git, root, only = "", isInput }) {
  const touched = new Map();
  const changedSince = (sha) => {
    if (!touched.has(sha)) {
      const files = changedFiles(sha, head, git);
      touched.set(sha, touchesAppleClient(files, isInput ?? appleInputFilter({ root })));
    }
    return touched.get(sha);
  };
  const { audited } = state;
  const due = (name) => !audited[name] || changedSince(audited[name].sha);
  const lastTurn = (name) => audited[name]?.at ?? "";
  const scenes = auditSceneNames(readFileSync(path.join(root, DEMO_SCENES), "utf8"))
    .filter((scene) => scene.includes(only) && due(scene))
    .sort((one, other) => lastTurn(one).localeCompare(lastTurn(other)));
  const shards = packScenes(scenes, (scene) => audited[scene]?.seconds);
  if (!due(SCROLL_UNIT)) return shards;
  const later = shards.findIndex(([scene]) => lastTurn(scene) > lastTurn(SCROLL_UNIT));
  return shards.toSpliced(later < 0 ? shards.length : later, 0, SCROLL_UNIT);
}

export function newInAudit({ outcome, audited, scenesAt }) {
  const seen = [...new Map(Object.values(audited).map(({ sha, at }) => [sha, at]))]
    .sort(([, one], [, other]) => other.localeCompare(one))
    .map(([sha]) => sha);
  const beforeItExisted = (scene) => {
    const without = seen.find((sha) => {
      const names = scenesAt(sha);
      return names && !names.includes(scene);
    });
    return without ?? null;
  };
  const since = (name) => {
    const last = audited[name];
    if (last) return last.over ? null : last.sha;
    return name === SCROLL_UNIT ? null : beforeItExisted(name);
  };
  return {
    scenes: outcome.scenes
      .map((scene) => ({ scene, since: since(scene) }))
      .filter((each) => each.since),
    scroll: outcome.red.includes(SCROLL_UNIT) ? since(SCROLL_UNIT) : null,
  };
}

function auditedAfter({ audited, round, outcome, scenesAt }) {
  const { head: sha, at } = round;
  const entries = round.tasks
    .flatMap((each) => each.results ?? [])
    .flatMap(({ seconds }) =>
      seconds && typeof seconds === "object" ? Object.entries(seconds) : [],
    )
    .map(([scene, seconds]) => [scene, { sha, at, seconds, over: outcome.scenes.includes(scene) }]);
  const scrolled = round.units.includes(SCROLL_UNIT) && !outcome.unrun.includes(SCROLL_UNIT);
  if (scrolled) entries.push([SCROLL_UNIT, { sha, at, over: outcome.red.includes(SCROLL_UNIT) }]);
  const names = scenesAt(sha);
  const kept = Object.entries(audited).filter(
    ([name]) => !names || name === SCROLL_UNIT || names.includes(name),
  );
  return Object.fromEntries([...kept, ...entries]);
}

export function closeAudit({ state, at, scenesAt }) {
  const { audit: round, audited } = state;
  const outcome = auditOutcome(round);
  const now = auditedAfter({ audited, round, outcome, scenesAt });
  const names = scenesAt(round.head) ?? [];
  const waiting = names.filter((name) => !now[name]);
  const oldest = names
    .map((name) => now[name]?.at)
    .filter(Boolean)
    .sort()[0];
  return {
    ...state,
    audit: null,
    audited: now,
    audits: [
      ...state.audits,
      {
        ...outcome,
        id: round.id,
        fresh: newInAudit({ outcome, audited, scenesAt }),
        waiting: waiting.length,
        oldest: oldest ?? null,
        told: false,
        at,
      },
    ].slice(-AUDITS_KEPT),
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

export function ownersSince({ fresh, mergesSince, reach }) {
  const owners = new Map();
  const starts = new Set([...fresh.scenes.map(({ since }) => since), fresh.scroll].filter(Boolean));
  for (const start of starts) {
    const scenes = fresh.scenes.filter(({ since }) => since === start).map(({ scene }) => scene);
    const here = { scenes, scroll: fresh.scroll === start };
    for (const [pull, owned] of auditOwners({ fresh: here, merges: mergesSince(start), reach })) {
      const before = owners.get(pull) ?? { scenes: [], scroll: false };
      owners.set(pull, {
        scenes: [...before.scenes, ...owned],
        scroll: before.scroll || here.scroll,
      });
    }
  }
  return owners;
}

const named = (scenes) => scenes.map((scene) => `\`${scene}\``).join("、");

export function auditComment({ outcome, scenes, scroll, runUrl }) {
  return [
    marker(outcome.id),
    `每晚的审计测了 main 的 \`${outcome.sha.slice(0, 9)}\`，和下面这些页面各自上一次审的时候比，多了新问题（${runUrl}）。这个 PR 在两次之间合进 main。`,
    ...(scenes.length > 0
      ? [`无障碍审计里超出登记表、这个 PR 改到的页面：${named(scenes)}。`]
      : []),
    ...(scroll
      ? [
          "跑滚动测速那台 Mac 上没过（滚动掉帧，或者健康数据种类清单和苹果开发包对不上）：这期间改了苹果客户端的 PR 都收到了这条。",
        ]
      : []),
    "请做这个 PR 的线程认领：看运行日志里的失败原因，因页面改动多出的无障碍问题修页面，不调高登记表的数；查清与本 PR 无关时在这里说明。",
  ].join("\n\n");
}

export function auditSummary({ outcome, owners }) {
  const { red, unrun, scenes, unfinished, left, fresh, waiting, oldest } = outcome;
  const state = red.length > 0 ? "没过" : unrun.length > 0 ? "没轮完" : "全过";
  const news = fresh.scenes.map(({ scene }) => scene);
  return [
    `每晚的无障碍审计和滚动测速 \`${outcome.sha.slice(0, 9)}\`：${state}，从开跑到结束 ${minutesOf(outcome)} 分钟。`,
    ...(scenes.length > 0 ? [`- 超出登记表的页面：${named(scenes)}`] : []),
    ...(news.length > 0 ? [`- 其中比各自上次审时新出现的：${named(news)}`] : []),
    ...(red.length > 0 ? [`- 没过的份：${named(red)}`] : []),
    ...(unfinished.length > 0 ? [`- 没审完的页面：${named(unfinished)}`] : []),
    ...(left.length > 0 ? [`- 时间到了没审的页面：${named(left)}`] : []),
    ...(unrun.length > 0 ? [`- 没有结果的，下一轮最先审：${named(unrun)}`] : []),
    ...(waiting > 0 ? [`- 还从来没审过的页面：${waiting} 个`] : []),
    ...(oldest ? [`- 审过的页面里，最久的一次在 ${oldest}`] : []),
    ...(owners.size > 0
      ? [`- 已留言请这些 PR 认领：${[...owners.keys()].map((pull) => `#${pull}`).join("、")}`]
      : []),
  ].join("\n");
}

const minutesOf = ({ at, startedAt }) =>
  Math.round((Date.parse(at) - Date.parse(startedAt)) / 60_000);

async function tell({ repo, number, body, id }) {
  const comments = await getPages(
    `repos/${repo}/issues/${number}/comments?per_page=100`,
    (page) => page,
  );
  if (alreadyClaimed(comments, id)) return;
  await gh(["api", "-X", "POST", `repos/${repo}/issues/${number}/comments`, "-f", `body=${body}`]);
}

const concludedBy = (state, run) =>
  state.audit !== null && running(state.audit).some((task) => !usesMac(task) && task.run === run);

async function main() {
  const { env } = process;
  const root = process.cwd();
  const repo = env.GITHUB_REPOSITORY;
  const run = env.GITHUB_RUN_ID;
  const git = gitIn(root);
  const store = createStateStore({ cwd: root });
  const ending = store.load().state.audit?.id ?? null;
  const concluding = concludedBy(store.load().state, run);
  const at = new Date().toISOString();
  const { audits } = concluding
    ? store.change((state) =>
        concludedBy(state, run)
          ? {
              ...closeAudit({ state, at, scenesAt: scenesIn(git) }),
              settledRuns: [...new Set([...state.settledRuns, run])],
            }
          : state,
      )
    : store.load().state;
  const runUrl = `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${run}`;
  for (const outcome of audits.filter(({ told }) => told === false)) {
    const { fresh } = outcome;
    const anyNew = fresh.scenes.length > 0 || fresh.scroll !== null;
    const owners = anyNew
      ? ownersSince({
          fresh,
          mergesSince: (sha) => mergesBetween(sha, outcome.sha, git),
          reach: sceneReachIn(root),
        })
      : new Map();
    for (const [number, { scenes, scroll }] of owners) {
      const body = auditComment({ outcome, scenes, scroll, runUrl });
      if (env.GITHUB_REF === "refs/heads/main") await tell({ repo, number, body, id: outcome.id });
      else process.stdout.write(`MAIN_IPHONE_REHEARSED comment #${number}\n${body}\n`);
    }
    store.change((state) => ({
      ...state,
      audits: state.audits.map((each) => (each.id === outcome.id ? { ...each, told: true } : each)),
    }));
    const text = auditSummary({ outcome, owners });
    process.stdout.write(
      `${text}\nMAIN_IPHONE_AUDIT red=${outcome.red.length} unrun=${outcome.unrun.length} minutes=${minutesOf(outcome)}\n`,
    );
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (concluding && outcome.id === ending && outcome.red.length + outcome.unrun.length > 0)
      process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
