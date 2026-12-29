import { afterEach, describe, expect, it } from "vitest";
import { type ProjectLineBench, projectLineBench } from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const OPENING = "帮我做个记账网页";
const PLAN = {
  action: "plan",
  title: "记一笔账",
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["能记一笔账"],
  avoid: "不要上线",
};
const FIRST = "现在能记一笔账了。";
const BOTH = "现在能记账，也能按月看总数。旧表格没写时区，我先按日本时间算。";

const manage = (id: string, args: Record<string, unknown>) => ({
  tools: [{ id, name: "project_manage", arguments: args }],
});

describe(
  "你不在的时候攒着，回来只看到一条（脚本模型走真的工具、收件箱和任务树）",
  { timeout: 90_000 },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;
    afterEach(() => bench.close(), 60_000);

    const main = () =>
      bench.query<{ id: string }>(
        "SELECT thread_id AS id FROM thread_messages WHERE role = 'owner' ORDER BY committed_at LIMIT 1",
      )[0]?.id as string;
    const lines = async (threadId = main()) => (await bench.shownIn(threadId)).lines;
    const buttons = async (threadId = main()) =>
      (await bench.shownIn(threadId)).buttons.map(({ labels }) => labels);
    const pushes = () => bench.query("SELECT 1 FROM web_push_outbox").length;
    const opened = async (more: readonly Record<string, unknown>[] = []) => {
      bench = await projectLineBench({
        chat: [
          manage("start", { action: "start", project: PROJECT }),
          manage("plan", PLAN),
          { text: "先做记一笔账。" },
          ...(more as never[]),
        ],
      });
      bench.answer = () => ({ run: "sleep 600" });
      await bench.talkToMain(OPENING);
      await bench.until(async () => (await lines()).includes("她：先做记一笔账。"));
    };
    const say = (args: Record<string, unknown>) =>
      bench.asCoordinator(PROJECT, { action: "say", ...args });
    const waiting = async () =>
      (
        (await bench.asCoordinator(PROJECT, { action: "view" })) as {
          readonly order: { readonly not_told_yet?: unknown };
        }
      ).order.not_told_yet;

    it("没看过之前后说的换掉先说的，回来才放一条；看过以后有新的才另起一条，没有就不说", async () => {
      await opened();
      const before = (await lines()).length;
      bench.ownerLooks(false);
      expect(await say({ kind: "usable", text: FIRST })).toEqual({
        said: false,
        waits_until_user_is_back: true,
      });
      expect(await waiting()).toEqual({ text: FIRST });
      await say({ kind: "usable", text: BOTH, options: ["换个时区"] });
      expect(await waiting()).toEqual({ text: BOTH, options: ["换个时区"] });
      expect(await lines()).toHaveLength(before);

      bench.ownerLooks(true);
      await bench.until(async () => (await lines()).length > before);
      expect((await lines()).slice(before)).toEqual([`她：${BOTH}`]);
      expect(await buttons()).toEqual([["换个时区"]]);
      expect(pushes()).toBe(0);
      await bench.until(async () => (await waiting()) === undefined);

      bench.ownerLooks(false);
      bench.ownerLooks(true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await lines()).toHaveLength(before + 1);

      bench.ownerLooks(false);
      await say({ kind: "usable", text: "能导出表格了。" });
      bench.ownerLooks(true);
      await bench.until(async () => (await lines()).length === before + 2);
      expect((await lines()).slice(before)).toEqual([`她：${BOTH}`, "她：能导出表格了。"]);
    });

    it("反向：正看着的当场说；要你定的不攒，攒着的先说完", async () => {
      await opened();
      const before = (await lines()).length;
      bench.ownerLooks(true);
      expect(await say({ kind: "usable", text: FIRST })).toEqual({ said: true });
      expect((await lines()).slice(before)).toEqual([`她：${FIRST}`]);

      bench.ownerLooks(false);
      await say({ kind: "usable", text: BOTH });
      const question = "有两件要你定：时区按日本时间，提醒先放网页里。我建议都这样。";
      await say({ kind: "ask", text: question, options: ["都照你说的", "我来选"] });
      expect(await waiting()).toBeUndefined();
      expect((await lines()).slice(before + 1)).toEqual([`她：${BOTH}`, `她：${question}`]);
      expect(await buttons()).toEqual([["都照你说的", "我来选"]]);
      expect(pushes()).toBe(1);

      await expect(
        say({ kind: "ask", text: question, options: ["一", "二", "三", "四"] }),
      ).rejects.toMatchObject({ code: "INPUT_INVALID" });
    });

    it("点按钮就当说了那句：统筹接着问换成哪个，回答下面又是能点的选择", async () => {
      await opened([
        manage("tell", { action: "tell", project: PROJECT }),
        manage("choices", { action: "choices", options: ["上海时间", "UTC"] }),
        { text: "按哪个算？" },
      ]);
      bench.ownerLooks(false);
      await say({ kind: "usable", text: BOTH, options: ["换个时区"] });
      bench.ownerLooks(true);
      await bench.until(async () => (await buttons()).length === 1);
      await bench.tap(main(), "换个时区");
      await bench.until(async () => (await lines()).at(-1) === "她：按哪个算？");
      expect((await lines()).slice(-3)).toEqual([
        "你：换个时区",
        `她：带给“${PROJECT}”了。`,
        "她：按哪个算？",
      ]);
      expect(await buttons()).toEqual([["换个时区"], ["上海时间", "UTC"]]);
    });

    it("在项目对话里也看得到那条和按钮，点了由统筹直接接", async () => {
      await opened([
        manage("choices", { action: "choices", options: ["上海时间", "UTC"] }),
        { text: "按哪个算？" },
      ]);
      const coordinator = bench.coordinatorOf(PROJECT) as string;
      bench.ownerLooks(false);
      await say({ kind: "usable", text: BOTH, options: ["换个时区"] });
      bench.ownerLooks(true);
      await bench.until(async () => (await buttons(coordinator)).length === 1);
      const inMain = (await lines()).length;
      await bench.tap(coordinator, "换个时区");
      await bench.until(async () => (await lines(coordinator)).at(-1) === "她：按哪个算？");
      expect((await buttons(coordinator)).at(-1)).toEqual(["上海时间", "UTC"]);
      expect(await lines()).toHaveLength(inMain);
    });
  },
);
