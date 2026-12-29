import { afterEach, describe, expect, it } from "vitest";
import { type ProjectLineBench, projectLineBench } from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const FIRST = "没登录的什么都看不到";
const SECOND = "给客户的链接不登录也能看";
const BACK = `换回原来说的：“${FIRST}”`;

const manage = (id: string, args: Record<string, unknown>) => ({
  tools: [{ id, name: "project_manage", arguments: args }],
});
const revise = (id: string, text: string, said: string) =>
  manage(id, { action: "revise", covers: [1], text, said });

describe(
  "换掉了以前说的话，能换回来（脚本模型走真的工具、任务树和账本）",
  {
    timeout: 90_000,
  },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;
    afterEach(() => bench.close(), 60_000);

    const replaced = async () => {
      const [project] = bench.query<{ id: string }>(
        "SELECT id FROM projects WHERE name = ?",
        PROJECT,
      );
      const { plan } = (await bench.ask("projects.page.read", {
        projectId: project?.id,
      })) as unknown as { plan: { replaced: { messageId: string; text: string }[] } };
      return plan.replaced;
    };
    const messageSaying = async (text: string) => {
      for (const { id, ref } of bench.query<{ id: string; ref: string }>(
        "SELECT id, content_ref AS ref FROM thread_messages WHERE id LIKE 'message:project:%'",
      ))
        if ((await bench.text(ref)) === text) return id;
      return undefined;
    };

    it("告诉你换掉了的那句下面能换回来；前后没换东西的回答没有；换回来以后都没有了", async () => {
      bench = await projectLineBench({
        chat: [
          manage("start", { action: "start", project: PROJECT }),
          manage("plan", {
            action: "plan",
            title: "客户看进度",
            goal: "做一个记账网页",
            background: "给家里用",
            done_when: [FIRST],
            avoid: "不要上线",
          }),
          { text: "先做登录。" },
          manage("tell", { action: "tell", project: PROJECT }),
          revise("revise", SECOND, "给客户一个不登录也能看的链接"),
          { text: "好，换成这样了。" },
          manage("ask", { action: "tell", project: PROJECT }),
          { text: "正在做登录。" },
          manage("back", { action: "tell", project: PROJECT }),
          revise("again", FIRST, BACK),
          { text: "换回来了。" },
        ],
      });
      bench.answer = () => ({ run: "sleep 600" });
      const hears = async (said: string, answer: string) => {
        await bench.talkToMain(said);
        return bench.until(() => messageSaying(answer));
      };

      await hears("帮我做个记账网页，没登录的什么都看不到", "先做登录。");
      expect(await replaced()).toEqual([]);
      const told = await hears("给客户一个不登录也能看的链接", "好，换成这样了。");
      const later = await hears("做到哪了", "正在做登录。");
      const offered = await replaced();
      expect(offered).toContainEqual({ messageId: told, text: FIRST });
      expect(offered.map(({ messageId }) => messageId)).not.toContain(later);
      await hears(BACK, "换回来了。");
      expect(await replaced()).toEqual([]);
    });
  },
);
