import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, expect, it } from "vitest";
import { developerWorld } from "../../apps/agent-service/test/support/developer-scene.ts";
import { installTestNodeRuntime } from "../fixtures/node-runtime.ts";

const HOUR = 3_600_000;
const MAIL_SUBJECT = "佐藤的晚饭";
const ROUTE_GROUP = {
  model: "group/himawari-main",
  cost: { input: 0.45, output: 1.8, cacheRead: 0.055, cacheWrite: 0.45 },
};
const RELEASE = "2026-12-24-507b6f5c";

let installation: Awaited<ReturnType<typeof installTestNodeRuntime>>;
let world: Awaited<ReturnType<typeof developerWorld>>;
let directory: string;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

beforeAll(async () => {
  installation = await installTestNodeRuntime();
  world = await developerWorld(new Date().toISOString());
  const scene = world.scene();
  scene.run({ at: hoursAgo(5), text: MAIL_SUBJECT, tools: [{ tool: "web_fetch" }] });
  scene.run({
    at: hoursAgo(4),
    text: MAIL_SUBJECT,
    tools: [
      { tool: "web_fetch", outcome: "failed", errorCode: "WEB_FETCH_UNREACHABLE" },
      { tool: "web_fetch", outcome: "failed", errorCode: "WEB_FETCH_TIMEOUT" },
      { tool: "web_fetch", outcome: "failed", errorCode: "SOMETHING_NEW" },
    ],
  });
  scene.run({
    at: hoursAgo(0.01),
    text: MAIL_SUBJECT,
    costMicros: 600_000,
    pricedAs: { model: ROUTE_GROUP.model, price: ROUTE_GROUP.cost },
  });
  for (const hours of [3, 2])
    scene.action({
      at: hoursAgo(hours),
      capability: "workspace.file.change",
      state: "not_done",
      title: MAIL_SUBJECT,
    });
  directory = await mkdtemp(path.join(testTemporaryRoot(), "developer-pages-"));
  await mkdir(path.join(directory, "mirror/scripts/operations"), { recursive: true });
  await mkdir(path.join(directory, "opt/releases"), { recursive: true });
  const release = path.join(directory, "opt/releases", RELEASE);
  await symlink(installation.runtimeRoot, release);
  await writeFile(
    path.join(directory, "unit.service"),
    `[Service]\nExecStart=${release}/bin/himawari-service\n`,
  );
  await writeFile(path.join(directory, "runuser"), '#!/bin/bash\nshift 3\nexec "$@"\n');
  await chmod(path.join(directory, "runuser"), 0o755);
  await writeFile(path.join(directory, "public.pem"), "unused");
  await copyFile(
    "scripts/operations/developer-pages.mjs",
    path.join(directory, "mirror/scripts/operations/developer-pages.mjs"),
  );
  await writeFile(
    path.join(directory, "config.json"),
    JSON.stringify({
      ownerId: "o1",
      agentId: "a1",
      stateRoot: world.stateRoot,
      modelDescriptors: [ROUTE_GROUP],
    }),
  );
  const mirror = path.join(directory, "mirror");
  for (const args of [
    ["init", "--quiet", "--initial-branch=main"],
    ["add", "."],
    ["commit", "--quiet", "-m", "main"],
  ])
    expect(
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args]).status,
    ).toBe(0);
}, 240_000);

afterAll(async () => {
  await world?.close();
  await installation?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function readBack(environment: Readonly<Record<string, string>> = {}) {
  const child = spawnSync("bash", ["scripts/operations/production-ops.sh", "developer-pages"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
      HIMAWARI_OPS_UNIT_PATH: path.join(directory, "unit.service"),
      HIMAWARI_OPS_RUNUSER: path.join(directory, "runuser"),
      HIMAWARI_OPS_MIRROR: path.join(directory, "mirror"),
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: path.join(world.stateRoot, "product.sqlite"),
      HIMAWARI_OPS_CONFIG: path.join(directory, "config.json"),
      HIMAWARI_OPS_PUBLIC_KEY: path.join(directory, "public.pem"),
      ...environment,
    },
  });
  return { status: child.status, lines: child.stdout.split("\n"), stderr: child.stderr };
}

it("用正在服务的版本把开发者每一页打开一遍，说出耗时和结论，不带主人的内容", () => {
  const { status, lines, stderr } = readBack();
  expect(stderr).toBe("");
  expect(lines[0]).toBe(`OPS_DEVPAGES_RELEASE ${RELEASE}`);
  expect(lines.filter((line) => line.startsWith("OPS_DEVPAGE_FAILED"))).toEqual([]);
  expect(lines.find((line) => line.startsWith("OPS_DEVPAGE errands "))).toMatch(
    /^OPS_DEVPAGE errands ms=\d+ blocks=\d+ judgement=bad title="改文件：没办成 2 次" /u,
  );
  expect(lines).toContain(
    'OPS_DEVPAGE_NOTE money ["按固定单价估的","$0.60","本月 1 次选了路由组，没记下是哪个模型答的，实际可能多也可能少"]',
  );
  expect(lines.some((line) => /^OPS_DEVPAGE run ms=\d+ /u.test(line))).toBe(true);
  expect(lines.some((line) => /^OPS_DEVPAGES opened=\d+ failed=0 /u.test(line))).toBe(true);
  expect(lines.join("\n")).not.toContain(MAIL_SUBJECT);
  expect(status).toBe(0);
});

it("[I-261229-wbcy] 工具出错的每一种原因都打开一遍，说出要不要管和那句日常话；反向：没登记的代号不露出来", () => {
  const { lines } = readBack();
  const pages = lines
    .filter((line) => line.startsWith("OPS_DEVPAGE toolerror "))
    .map((line) => line.replace(/^.* judgement=/u, ""));
  expect(pages).toEqual([
    'unsure page="打开网页没成功" title="说不准：出错的 1 轮，看不出办没办成" detail="这是工具自己报的错，原文在每一步里。"',
    'unsure page="网页等太久，没读到" title="说不准：出错的 1 轮，看不出办没办成" detail="等到时限也没有内容回来。"',
    'unsure page="网页打不开" title="说不准：出错的 1 轮，看不出办没办成" detail="页面不存在、要登录，或者网站不让读。"',
  ]);
  expect(lines.join("\n")).not.toContain(MAIL_SUBJECT);
});

it("有一页读不出来就说是哪一页，并以失败结束", async () => {
  const broken = path.join(directory, "empty.sqlite");
  await writeFile(broken, "");
  const { status, lines } = readBack({ HIMAWARI_OPS_DATABASE: broken });
  expect(lines).toContain("OPS_DEVPAGE_FAILED home SQLITE_ERROR");
  expect(status).not.toBe(0);
});
