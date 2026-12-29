import { afterEach, describe, expect, it } from "vitest";
import { type ProjectLineBench, projectLineBench } from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const OPENING = "帮我做个记账网页";
const ELSEWHERE = "对了，明天早上八点提醒我带伞";
const BOTH = "首页标题改成“家里的账”，还有明天早上八点提醒我带伞";

const manage = (id: string, args: Record<string, unknown>) => ({
  tools: [{ id, name: "project_manage", arguments: args }],
});
const OPENED = [
  manage("start", { action: "start", project: PROJECT }),
  manage("plan", {
    action: "plan",
    title: "记一笔账",
    goal: "做一个记账网页",
    background: "给家里用",
    done_when: ["能记一笔账"],
    avoid: "不要上线",
  }),
  { text: "先做记一笔账。" },
];

describe(
  "在项目对话里说起别的事，转给主对话答（脚本模型走真的工具、收件箱和任务树）",
  { timeout: 90_000 },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;
    afterEach(() => bench.close(), 60_000);

    const main = () =>
      bench.query<{ id: string }>(
        "SELECT thread_id AS id FROM thread_messages WHERE role = 'owner' ORDER BY committed_at LIMIT 1",
      )[0]?.id as string;
    const lines = async (threadId: string) => (await bench.shownIn(threadId)).lines;
    const opened = async () => {
      bench.answer = () => ({ run: "sleep 600" });
      await bench.talkToMain(OPENING);
      await bench.until(async () => (await lines(main())).includes("她：先做记一笔账。"));
      return bench.coordinatorOf(PROJECT) as string;
    };
    const words = async () =>
      Promise.all(
        bench
          .query<{ ref: string }>(
            `SELECT said.content_ref AS ref FROM project_words words
             JOIN thread_messages said ON said.id = words.message_id`,
          )
          .map(({ ref }) => bench.text(ref)),
      );

    it("整句和项目无关：主对话照平常那样答，项目里只留一行，也不算进项目的话", async () => {
      bench = await projectLineBench({
        chat: [
          ...OPENED,
          manage("away", { action: "to_main" }),
          { text: "好，明早八点提醒你带伞。" },
        ],
      });
      const coordinator = await opened();
      await bench.talkIn(coordinator, ELSEWHERE);
      await bench.until(
        async () => (await lines(main())).at(-1) === "她：好，明早八点提醒你带伞。",
      );

      expect((await lines(main())).slice(-2)).toEqual([
        `你：${ELSEWHERE}（在${PROJECT}里说的）`,
        "她：好，明早八点提醒你带伞。",
      ]);
      expect((await lines(coordinator)).slice(-2)).toEqual([
        `你：${ELSEWHERE}`,
        "她：转给主对话了。（转给主对话）",
      ]);
      expect(await words()).toEqual([OPENING]);
    });

    it("一句里两样都有：项目的事照办，主对话只来一次，再说回这个项目也不会收两遍", async () => {
      bench = await projectLineBench({});
      await bench.inMain(OPENING, { action: "start", project: PROJECT });
      const coordinator = bench.coordinatorOf(PROJECT) as string;
      const heard = await bench.talkIn(coordinator, BOTH);
      const away = { action: "to_main", keep_going: true };
      expect((await bench.inRun(heard, away)).closingWords).toBeUndefined();
      await bench.inRun(heard, away);
      await bench.inRun(heard, { action: "to_main" });

      expect((await lines(main())).filter((line) => line.startsWith(`你：${BOTH}`))).toEqual([
        `你：${BOTH}（在${PROJECT}里说的）`,
      ]);
      expect((await lines(coordinator)).at(-1)).toBe(`你：${BOTH}（转给主对话）`);
      expect(await words()).toEqual([OPENING, BOTH]);

      const moved = bench.query<{ run: string }>(
        "SELECT run_id AS run FROM thread_messages WHERE thread_id = ? ORDER BY sequence DESC LIMIT 1",
        main(),
      )[0]?.run as string;
      await expect(bench.inRun(moved, { action: "tell", project: PROJECT })).rejects.toMatchObject({
        code: "NOTHING_SAID",
      });
    });

    it("不是在项目对话里说的，转不回主对话", async () => {
      bench = await projectLineBench({});
      await bench.inMain(OPENING, { action: "start", project: PROJECT });
      await expect(bench.asCoordinator(PROJECT, { action: "to_main" })).rejects.toMatchObject({
        code: "NOTHING_SAID",
      });
    });
  },
);
