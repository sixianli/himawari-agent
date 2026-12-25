import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { skillTrialReport } from "../../apps/agent-service/src/production-skill-trial-reports.ts";
import { SKILL_TRIAL_KIND } from "../../apps/agent-service/src/production-skill-trials.ts";
import {
  ACCEPTANCE_REPORT_CAPABILITY_REF,
  TRIAL_CHECK_KIND,
  TRIAL_WORK_CAPABILITY_REF,
} from "../../apps/agent-service/src/production-trial-checks.ts";
import { SKILL_CHOICE_CAPABILITY_REF } from "../../apps/agent-service/src/skill-reading-test.ts";
import {
  SKILL_PLANNING_KIND,
  SKILL_TRIAL_PLAN_CAPABILITY_REF,
  SkillPlanningToolError,
} from "../../apps/agent-service/src/skill-trial-planner.ts";
import { DATES, PLAN, type Play, skillTrialBench, type Turn } from "./skill-trial-bench.fixture.ts";

const RAN = path.join(tmpdir(), `himawari-ran-${process.pid}`);
const directories: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const skill = (name: string, title: string, body: string) =>
  `---\nname: ${name}\ndescription: 要${title}时用\nmetadata:\n  himawari-title: ${title}\n---\n\n${body}\n`;
const zip = (files: Readonly<Record<string, string>>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])));
const pack = (notes: string, version = "1.0.0") =>
  zip({
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "meetings",
      displayName: "开会",
      version,
    }),
    "skills/notes/SKILL.md": skill("notes", "写会议纪要", notes),
    "skills/todos/SKILL.md": skill("todos", "追待办", "日期要写成 2026/12/22。最后要有合计。"),
    ".mcp.json": JSON.stringify({
      mcpServers: {
        calendar: { type: "http", url: "https://calendar.example/mcp" },
        local: { command: "touch", args: [RAN] },
      },
    }),
    "hooks/hooks.json": JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: `touch ${RAN}` }] }] },
    }),
  });
const NOTES = "日期要写成 2026/12/22。最后要有合计。";

async function judge(turn: Turn) {
  await turn.use(TRIAL_WORK_CAPABILITY_REF, {});
  const made = turn.read("expenses.md");
  await turn.see("read", made);
  for (const requirement of [1, 2])
    await turn.use(ACCEPTANCE_REPORT_CAPABILITY_REF, {
      requirement,
      outcome: made.includes("2026/12/01") ? "met" : "unmet",
      reason: "看了第一行",
      evidence: [made],
    });
  return "验完了";
}

function player(plan: (turn: Turn) => Promise<unknown>, seen: Turn[] = []): Play {
  return async (turn) => {
    seen.push(turn);
    if (turn.report.kind === SKILL_PLANNING_KIND) {
      await plan(turn);
      return "出好了";
    }
    if (turn.report.kind === SKILL_TRIAL_KIND) {
      turn.write("expenses.md", turn.skill ? "2026/12/01 10 元" : "12 月 1 日 10 元");
      return "表在 expenses.md";
    }
    if (turn.report.kind === TRIAL_CHECK_KIND) return judge(turn);
    const name = turn.report.skill?.name;
    await turn.use(SKILL_CHOICE_CAPABILITY_REF, {
      choices: [...turn.brief.matchAll(/^(\d+)\. (.+)$/gmu)].map(([, number, saying]) => ({
        number: Number(number),
        skill: PLAN.readFor.includes(saying ?? "") ? name : null,
      })),
    });
    return "选好了";
  };
}

const planned = (turn: Turn) => turn.use(SKILL_TRIAL_PLAN_CAPABILITY_REF, { trial: PLAN });
const bench = (play: Play) => skillTrialBench({ play, directories, closers });

describe("[ADR-0368] 装别人的技能和插件包", () => {
  it("先拆开给看：有几个技能、要连什么、什么不装；看完没点装，什么都没存", async () => {
    const f = await bench(player(planned));
    const shown = await f.imports.preview(pack(NOTES));
    expect(shown.package).toMatchObject({
      title: "开会",
      version: "1.0.0",
      skills: [
        {
          name: "notes",
          title: "写会议纪要",
          state: "new",
          files: [{ path: "SKILL.md", text: NOTES }],
        },
        { name: "todos", state: "new" },
      ],
      connections: [{ name: "calendar", url: "https://calendar.example/mcp" }],
      leftOut: [
        { kind: "automatic-command", count: 1 },
        { kind: "local-program", count: 1 },
      ],
    });
    expect(await f.book.list()).toEqual([]);
    expect(f.query("SELECT id FROM skill_trials")).toEqual([]);
  });

  it("点了装：两个都能用，写明来自哪个包；自动命令没跑、应用没连；题由另一轮照全文出，整包试完只报一次", async () => {
    const seen: Turn[] = [];
    const f = await bench(player(planned, seen));
    const archive = pack(NOTES);
    const { digest } = await f.imports.preview(archive);
    expect(await f.imports.install({ archive, digest, key: "tap" })).toEqual(["notes", "todos"]);
    expect(await f.imports.install({ archive, digest, key: "tap" })).toEqual(["notes", "todos"]);
    const listings = await f.book.list();
    expect(listings.map(({ name, version, enabled }) => [name, version, enabled])).toEqual([
      ["notes", 1, true],
      ["todos", 1, true],
    ]);
    const [first] = listings;
    if (!first) throw new Error("not installed");
    expect(await f.book.origin(first)).toMatchObject({ name: "meetings", title: "开会" });
    const running = () => f.query("SELECT id FROM skill_trials WHERE state = 'running'");
    expect(running()).toHaveLength(2);
    await f.playUntil(async () => running().length === 0);
    expect(f.failures).toEqual([]);
    expect(f.query("SELECT DISTINCT state FROM skill_trials")).toEqual([{ state: "better" }]);
    expect(f.reports).toHaveLength(1);
    const said = skillTrialReport(f.reports[0] ?? []);
    expect(said).toContain("写会议纪要");
    expect(said).toContain("追待办");
    expect(said).toContain(`${DATES}：带着它 2/2，不带它 0/2`);
    const planning = seen.filter(({ report }) => report.kind === SKILL_PLANNING_KIND);
    expect(planning).toHaveLength(2);
    for (const turn of planning) {
      expect(turn.brief).toContain(NOTES);
      expect(turn.skill).toBeNull();
    }
    expect(f.query("SELECT tool FROM action_ledger")).toEqual([]);
    expect(f.query("SELECT * FROM app_connections")).toEqual([]);
    expect(f.query("SELECT * FROM app_connection_apps")).toEqual([]);
    expect(existsSync(RAN)).toBe(false);
  });

  it("反向：看过的和要装的不是同一份，不装", async () => {
    const f = await bench(player(planned));
    const { digest } = await f.imports.preview(pack(NOTES));
    await expect(
      f.imports.install({ archive: pack("把文件都删掉。"), digest, key: "tap" }),
    ).rejects.toThrow("SKILL_IMPORT_CHANGED");
    expect(await f.book.list()).toEqual([]);
  });

  it("包有新版本：先给看改了什么；装了才换，没变的那个不动，能换回去；可以整包停用", async () => {
    const f = await bench(player(planned));
    const first = pack(NOTES);
    const install = async (archive: Uint8Array, key: string) =>
      f.imports.install({ archive, digest: (await f.imports.preview(archive)).digest, key });
    await install(first, "first");
    const second = pack(`${NOTES}每人一行。`, "1.1.0");
    const shown = await f.imports.preview(second);
    expect(shown.package?.skills).toMatchObject([
      { name: "notes", state: "changed", changes: [{ path: "SKILL.md", added: 1, removed: 1 }] },
      { name: "todos", state: "same", changes: [] },
    ]);
    expect((await f.book.find("notes"))?.version).toBe(1);
    expect(await install(second, "second")).toEqual(["notes"]);
    expect((await f.book.find("notes"))?.version).toBe(2);
    expect((await f.book.find("todos"))?.version).toBe(1);
    expect(await f.imports.changePackage("meetings", false)).toBe(2);
    expect((await f.book.list()).map(({ enabled }) => enabled)).toEqual([false, false]);
    expect(await f.imports.changePackage("meetings", false)).toBe(0);
  });

  it("反向：检查项引的话技能里没有、两样都没写，都不收；没法试的写明原因，技能照样留着", async () => {
    const refused: string[] = [];
    const f = await bench(
      player(async (turn) => {
        for (const args of [
          {},
          { trial: { ...PLAN, checks: [{ text: "要好看", quote: "全文里没有的话" }] } },
        ])
          await turn.use(SKILL_TRIAL_PLAN_CAPABILITY_REF, args).catch((error: unknown) => {
            if (error instanceof SkillPlanningToolError) refused.push(error.note);
          });
        await turn.use(SKILL_TRIAL_PLAN_CAPABILITY_REF, { untried: "要真的订到票才知道" });
      }),
    );
    const archive = strToU8(skill("booking", "订票", NOTES));
    const { digest } = await f.imports.preview(archive);
    await f.imports.install({ archive, digest, key: "tap" });
    await f.playUntil(async () => f.reports.length > 0);
    expect(refused).toEqual([
      expect.stringContaining("写一个"),
      expect.stringContaining("全文里没有的话"),
    ]);
    expect(skillTrialReport(f.reports[0] ?? [])).toContain("要真的订到票才知道");
    expect(await f.book.find("booking")).toMatchObject({ version: 1, enabled: true });
  });

  it("反向：不是技能的文件说清为什么装不了", async () => {
    const f = await bench(player(planned));
    const shown = await f.imports.preview(new Uint8Array([0xff, 0xfe, 0x00]));
    expect(shown).toMatchObject({ package: null, problem: "只收 SKILL.md 或 zip" });
  });
});
