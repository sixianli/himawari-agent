import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeGithub, fakeGithub } from "../support/fake-github.ts";
import { alsoDo, githubWork } from "../support/github-work.ts";
import {
  heard,
  type ModelAnswer,
  type ProjectLineBench,
  projectLineBench,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT = "记账网页";
const REPOSITORY = "andy/ledger";
const CONTRACT = "contracts/entry.txt";
const START = {
  action: "start",
  project: PROJECT,
  title: "记账网页",
  goal: "做一个记账网页",
  background: "给家里用",
  done_when: ["格式定好", "能记一笔"],
  avoid: "不要上线",
  repository: REPOSITORY,
};
const LINES = [
  alsoDo("格式", { covers: [1], keeps: [CONTRACT] }),
  alsoDo("记一笔", { covers: [2], uses: [CONTRACT] }),
  alsoDo("说明"),
];

describe("几件之间说话（真的 Pi 程序、真的 git）", { timeout: 120_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;
  let github: FakeGithub;
  const work = githubWork(() => ({ bench, github }), REPOSITORY);

  beforeEach(async () => {
    github = await fakeGithub();
    await github.add(REPOSITORY);
    bench = await projectLineBench({ github: github.app });
    github.notify = (repository) => bench.hear(repository);
  }, 60_000);
  afterEach(async () => {
    await bench.close();
    await github.close();
  }, 60_000);

  const tell = (to: string, kind: string, text: string, more: object = {}): ModelAnswer => ({
    tool: "project_tell",
    arguments: { to, kind, about: CONTRACT, text, ...more },
  });
  const wait: ModelAnswer = { run: "sleep 0.5" };
  const saw = (title: string, words: string) =>
    bench.asked.some(
      (asked) => heard(asked).includes(`把“${title}”加上`) && heard(asked).includes(words),
    );
  const script = (steps: Readonly<Record<string, (told: string) => ModelAnswer | undefined>>) => {
    const over = new Set<string>();
    bench.answer = (asked) => {
      const told = heard(asked);
      const title = /你只做这一件：把“(.+?)”加上/u.exec(told)?.[1] ?? "";
      const next = steps[title]?.(told);
      if (next) return next;
      if (over.has(title)) return { text: "做好了" };
      over.add(title);
      return work.make(asked, title, `echo ${title} > ${title}.txt`);
    };
  };

  const askTwiceThenPlan = () => {
    const said = new Set<string>();
    const once = (key: string, answer: ModelAnswer) => {
      if (said.has(key)) return undefined;
      said.add(key);
      return answer;
    };
    script({
      记一笔: (told) => {
        const first = once("ask", tell("格式", "ask", "金额用分还是元"));
        if (first) return first;
        if (!told.includes("回你了")) return wait;
        return (
          once("again", tell("格式", "ask", "那日期呢")) ??
          once("plan", tell("统筹", "plan", "这件太大"))
        );
      },
      格式: (told) => {
        const code = /answers 写 ([0-9a-f]+)/u.exec(told)?.[1];
        if (code === undefined) return wait;
        return once("reply", tell("记一笔", "ask", "用整数分", { answers: code }));
      },
    });
  };

  it("统筹正说到一半时来的信并进这一轮：模型真的看到了，核对时也读得到", async () => {
    askTwiceThenPlan();
    bench.beforeChatAnswers = async () => {
      const told = await bench.coordinatorMessages();
      if (!told.includes("那日期呢") || told.includes("这件太大")) return;
      await bench.until(async () => (await bench.coordinatorMessages()).includes("这件太大"));
    };
    await bench.manage({ ...START, lines: LINES });
    await bench.until(() => JSON.stringify(bench.chatSaw).includes("这件太大"));
    expect(
      bench.query(
        "SELECT 1 FROM inbox_events WHERE reason_code = 'subthread_joined' AND thread_id = ?",
        bench.coordinatorOf(START.title),
      ),
    ).toHaveLength(1);
    expect(await bench.coordinatorMessages()).toContain("这件太大");
    expect(bench.failures).toEqual([]);
  });

  it("有关系的两件能直接问答，一来一回就结束；同一处再问、计划不对，都到统筹手上", async () => {
    askTwiceThenPlan();
    await bench.manage({ ...START, lines: LINES });
    await bench.until(async () => (await bench.coordinatorMessages()).includes("这件太大"));
    expect(saw("格式", "【另一件“记一笔”问你】")).toBe(true);
    expect(saw("格式", "金额用分还是元")).toBe(true);
    expect(saw("记一笔", "用整数分")).toBe(true);
    expect(saw("格式", "那日期呢")).toBe(false);
    const coordinator = await bench.coordinatorMessages();
    expect(coordinator).toContain("那日期呢");
    expect(coordinator).toContain("已经一来一回过，还没说清");
    expect(coordinator).not.toContain("金额用分还是元");
    expect(saw("说明", "【和你有关的几件】")).toBe(false);
    expect(saw("记一笔", "【和你有关的几件】")).toBe(true);
    expect(saw("记一笔", `- 格式：管 ${CONTRACT}`)).toBe(true);
    expect(saw("格式", `- 记一笔：照着做 ${CONTRACT}`)).toBe(true);
    expect(bench.failures).toEqual([]);
  });

  it("反向：没关系的带不过去，编号不对的退回；没回就交活的，那句话转给统筹", async () => {
    const said = new Set<string>();
    const once = (key: string, answer: ModelAnswer) => {
      if (said.has(key)) return undefined;
      said.add(key);
      return answer;
    };
    script({
      说明: (told) =>
        once("stranger", tell("格式", "ask", "你在做什么")) ??
        (told.includes("没有带过去：项目里") ? undefined : wait),
      记一笔: (told) =>
        once("ask", tell("格式", "ask", "金额用分还是元")) ??
        once("wrong", tell("格式", "ask", "好的", { answers: "000000000000" })) ??
        (told.includes("answers 写的编号没有在等你回") ? undefined : wait),
      格式: (told) => (told.includes("金额用分还是元") ? undefined : wait),
    });
    await bench.manage({ ...START, lines: LINES });
    await bench.until(async () =>
      (await bench.coordinatorMessages()).includes("别的件问它的这几句它没有回"),
    );
    await bench.until(
      () => saw("说明", "没有带过去：项目里") && saw("记一笔", "answers 写的编号没有在等你回"),
    );
    expect(saw("格式", "你在做什么")).toBe(false);
    expect(await bench.coordinatorMessages()).toContain("金额用分还是元");
    const board = (await bench.asCoordinator(PROJECT, { action: "view" })) as {
      letters: { from: string; to: string; text: string }[];
    };
    expect(board.letters).toMatchObject([{ from: "记一笔", to: "格式", text: "金额用分还是元" }]);
  });
});
