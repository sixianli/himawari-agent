import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeGithub } from "../support/fake-github.ts";
import { alsoDo, githubWork } from "../support/github-work.ts";
import {
  COMMIT,
  checker,
  heard,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const plan = (title: string) => ({
  action: "plan",
  title,
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["能看到合计"],
  avoid: "不要上线",
});

describe(
  "项目里的文件分你给的和做出来的（真的 Pi 程序、真的电脑文件夹和账本）",
  {
    timeout: 90_000,
  },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;

    beforeEach(async () => {
      bench = await projectLineBench();
      bench.check = checker({ look: "cat ~/files/given/账单.csv" });
    }, 60_000);
    afterEach(() => bench.close(), 60_000);

    const mainThread = () =>
      bench.query<{ id: string }>(
        "SELECT thread_id AS id FROM thread_messages ORDER BY rowid LIMIT 1",
      )[0]?.id as string;
    const shown = async () => {
      const [project] = bench.query<{ id: string }>(
        "SELECT id FROM projects WHERE name = ?",
        PROJECT,
      );
      const { files } = (await bench.ask("projects.page.read", {
        projectId: project?.id,
      })) as unknown as { files: Record<"given" | "made", { name: string; sizeBytes: number }[]> };
      return {
        given: files.given.map(({ name }) => name),
        made: files.made.map(({ name, sizeBytes }) => `${name} ${sizeBytes}`),
      };
    };
    const returned = (thread: string, times = 1) =>
      bench.until(
        () =>
          bench.query(
            "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
            thread,
          ).length >= times,
      );
    const say = async (thread: string, said: string, name?: string) => {
      const run = await bench.talkIn(thread, said);
      if (name) await bench.attach(run, name, new TextEncoder().encode("a,1\nb,2\n"));
      return run;
    };

    it("随话附的文件进电脑，做的和验收的都读得到；做出来的成品收进项目，没改过的不重复收；没交给项目的附件不进", async () => {
      await bench.inMain("你好", { action: "view" });
      const main = mainThread();
      await say(main, "这张和项目没关系", "体检.csv");
      expect(
        (
          await bench.inRun(await say(main, "做个记账网页，账单在这", "账单.csv"), {
            action: "start",
            project: PROJECT,
          })
        ).value,
      ).toBeDefined();
      bench.answer = (asked) =>
        ranTool(asked)
          ? { text: "做好了" }
          : {
              run: `ls ~/files/given && mkdir -p ~/files/out && wc -l < ~/files/given/账单.csv > ~/files/out/合计.txt && ${COMMIT}`,
            };
      const first = (await bench.asCoordinator(PROJECT, plan("算合计")))["subthread"] as string;
      await returned(first);

      expect(await bench.coordinatorMessages()).toContain("（附了文件：账单.csv）");
      expect(JSON.stringify(bench.asked)).not.toContain("体检.csv");
      expect(bench.checks.map(heard).join()).toContain("a,1");
      expect(await shown()).toEqual({ given: ["账单.csv"], made: ["合计.txt 2"] });

      await bench.asCoordinator(PROJECT, plan("算合计时去掉空行"));
      await returned(first, 2);
      expect(await shown()).toEqual({ given: ["账单.csv"], made: ["合计.txt 2"] });
      expect(bench.failures).toEqual([]);
    });

    it("什么都没给、也没做出成品：两组都是空的", async () => {
      bench.check = checker({ look: "ls" });
      await bench.inMain("做个记账网页", { action: "start", project: PROJECT });
      bench.answer = (asked) =>
        ranTool(asked) ? { text: "做好了" } : { run: `echo 1 > a.txt && ${COMMIT}` };
      const line = (await bench.asCoordinator(PROJECT, plan("算合计")))["subthread"] as string;
      await returned(line);
      expect(await shown()).toEqual({ given: [], made: [] });
      expect(bench.failures).toEqual([]);
    });
  },
);

describe("一件做出来的成品，另一件读得到（真的 git、两台电脑）", { timeout: 120_000 }, () => {
  useSqliteContractExecution("direct");

  it("等前一件的那件开工时，电脑里已经有前一件的成品；前一件开工时还没有", async () => {
    const github = await fakeGithub();
    await github.add("andy/ledger");
    const bench = await projectLineBench({ github: github.app });
    github.notify = (repository) => bench.hear(repository);
    try {
      const work = githubWork(() => ({ bench, github }), "andy/ledger");
      bench.answer = (asked) => {
        if (ranTool(asked)) return { text: "做好了" };
        const name = /你只做这一件：把“(.+?)”加上/u.exec(heard(asked))?.[1] ?? "别的";
        return work.make(
          asked,
          name,
          `(cat ~/files/made/口径.txt || echo 还没有) > ${name}.txt 2>/dev/null; cat ${name}.txt; mkdir -p ~/files/out; [ ${name} = 首页 ] || echo 按月合计 > ~/files/out/口径.txt`,
        );
      };
      await bench.manage({
        ...plan("记账网页"),
        action: "start",
        project: PROJECT,
        repository: "andy/ledger",
        lines: [alsoDo("地基", { covers: [1] }), alsoDo("首页", { after: ["地基"] })],
      });
      await bench.manage({ action: "auto_merge", project: PROJECT, on: true });
      await bench.until(() => work.merged().length === 2);
      const saw = (name: string) =>
        JSON.stringify(
          bench.asked
            .filter((asked) => ranTool(asked) && heard(asked).includes(`把“${name}”加上`))
            .map(({ messages }) => messages.filter(({ role }) => role === "tool")),
        );
      expect(saw("地基")).toContain("还没有");
      expect(saw("首页")).toContain("按月合计");
    } finally {
      await bench.close();
      await github.close();
    }
  });
});
