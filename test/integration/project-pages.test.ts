import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COMMIT,
  checker,
  lastSaid,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const KEY = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz0123456789ABCD"].join("-");
const PROGRAM = JSON.stringify({
  version: "0.0.1",
  configurations: [
    { name: "记账", runtimeExecutable: "node", runtimeArgs: ["app.js"], port: 4321 },
  ],
});
const FIRST = [
  "mkdir -p src .claude",
  "printf 'one\\ntwo\\nthree\\n' > src/sum.txt",
  "printf 'gone\\n' > old.txt",
  "seq 1 40 > numbers.txt",
  `printf '%s' '${PROGRAM}' > .claude/launch.json`,
  COMMIT,
].join(" && ");
const SECOND = [
  "printf 'one\\nTWO\\nthree\\n' > src/sum.txt",
  "rm old.txt",
  "git mv numbers.txt 数字.txt",
  "printf '\\0\\1\\2' > picture.bin",
  "printf 'x\\rdiff --git a/x b/x\\n--- a\\n' > tricky.txt",
  "seq 1 400000 > big.txt",
  COMMIT,
].join(" && ");

describe(
  "App 里的项目列表、项目页、看改动、看文件（真的 Pi 程序、真的 git 仓库、真的账本）",
  { timeout: 90_000 },
  () => {
    useSqliteContractExecution("direct");
    let bench: ProjectLineBench;

    beforeEach(async () => {
      bench = await projectLineBench();
    }, 60_000);
    afterEach(() => bench.close(), 60_000);

    const ask = (type: string, payload: object, ownerId?: string) =>
      bench.ask(type, payload, ownerId);
    const projectId = async () =>
      ((await ask("projects.list.read", {}))["projects"] as { projectId: string }[])[0]
        ?.projectId as string;
    const returned = (threadId: string, times = 1) =>
      bench.until(
        () =>
          bench.query(
            "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
            threadId,
          ).length >= times,
      );

    it("正向：没有项目时列表是空的；做好以后写逐条过没过、证据、能打开什么，改动和文件都看得到", async () => {
      expect(await ask("projects.list.read", {})).toMatchObject({ projects: [] });
      bench.answer = (asked) =>
        ranTool(asked)
          ? { text: "做好了" }
          : { run: lastSaid(asked)?.includes("改大写") ? SECOND : FIRST };
      bench.check = checker({ look: "cat src/sum.txt" });
      const line = await bench.open({ done_when: ["能看到三行"] });
      const id = await projectId();
      await returned(line);
      expect(await ask("projects.page.read", { projectId: id })).toMatchObject({
        name: "记账网页",
        state: "done",
        threadId: line,
        program: "记账",
        requirements: [{ text: "能看到三行", outcome: "met", reason: "真的试过" }],
        versions: [{ number: 1, title: "做记账网页", program: "记账" }],
      });
      const page = await ask("projects.page.read", { projectId: id });
      const check = (page["requirements"] as { check: object }[])[0]?.check;
      const proof = await ask("projects.check.read", { projectId: id, ...check });
      expect(proof).toMatchObject({
        text: "能看到三行",
        evidence: [{ kind: "command_output", title: "cat src/sum.txt" }],
      });
      expect((proof["evidence"] as { text: string }[])[0]?.text).toMatch(/^one\ntwo\nthree/u);

      const first = await ask("projects.changes.read", { projectId: id, version: 1 });
      expect(first["since"]).toBeNull();
      expect((first["files"] as { path: string }[]).map(({ path }) => path)).toEqual([
        ".claude/launch.json",
        "numbers.txt",
        "old.txt",
        "src/sum.txt",
      ]);

      await bench.send("改大写", ["第二行是大写"]);
      await returned(line, 2);
      const second = await ask("projects.changes.read", { projectId: id, version: 2 });
      expect(second["since"]).toBe(1);
      expect(second["files"]).toMatchObject([
        { path: "big.txt", kind: "too_large", added: 400_000, hunks: [] },
        { path: "old.txt", kind: "lines", added: 0, removed: 1 },
        { path: "picture.bin", kind: "binary", hunks: [] },
        {
          path: "src/sum.txt",
          kind: "lines",
          added: 1,
          removed: 1,
          hunks: [
            {
              lines: [
                { change: "context", oldNumber: 1, newNumber: 1 },
                { change: "removed", oldNumber: 2, newNumber: null, parts: [{ text: "two" }] },
                { change: "added", oldNumber: null, newNumber: 2, parts: [{ text: "TWO" }] },
                { change: "context", oldNumber: 3, newNumber: 3 },
              ],
            },
          ],
        },
        { path: "tricky.txt", kind: "lines", added: 2, removed: 0 },
        { path: "数字.txt", previousPath: "numbers.txt", kind: "lines", added: 0, hunks: [] },
      ]);
    });

    it("正向：文件夹在前、文件在后，点开看原文；旧的一版也看得到；反向：太大的、不是文字的、没有的照实说", async () => {
      bench.answer = (asked) =>
        ranTool(asked) ? { text: "做好了" } : { run: `${FIRST} && ${SECOND}` };
      bench.check = checker({ look: "cat src/sum.txt" });
      await returned(await bench.open({ done_when: ["能看到三行"] }));
      const id = await projectId();
      const at = (path: string, version: number | null = 1) =>
        ask("projects.files.read", { projectId: id, version, path });
      const root = await at("");
      expect(root["kind"]).toBe("directory");
      expect((root["entries"] as { name: string }[]).map(({ name }) => name)).toEqual([
        ".claude",
        "src",
        "big.txt",
        "picture.bin",
        "tricky.txt",
        "数字.txt",
      ]);
      expect(await at("src")).toMatchObject({ entries: [{ name: "sum.txt", directory: false }] });
      expect(await at("src/sum.txt")).toMatchObject({ kind: "text", text: "one\nTWO\nthree\n" });
      expect(await at("big.txt")).toMatchObject({ kind: "too_large", text: null });
      expect(await at("picture.bin")).toMatchObject({ kind: "binary", sizeBytes: 3, text: null });
      expect(await at("没有.txt")).toMatchObject({ kind: "missing" });
      for (const outside of ["../../etc/passwd", "/etc/passwd", "src/../..", "./src"])
        await expect(at(outside)).rejects.toThrow("expected a path inside the project");
    });

    it("正向：还没提交的改动也看得到，不动原来的暂存区；反向：没全过不写做好了，也没有能打开的", async () => {
      bench.answer = (asked) => (ranTool(asked) ? { text: "做好了" } : { run: FIRST });
      bench.check = checker({
        look: "cat src/sum.txt",
        judge: () => ({ outcome: "unmet", reason: "少一行" }),
      });
      const line = await bench.open({ done_when: ["能看到三行"] });
      await bench.until(
        () =>
          bench.query("SELECT 1 FROM subthreads WHERE thread_id = ? AND status = 'returned'", line)
            .length > 0,
      );
      const id = await projectId();
      expect(await ask("projects.page.read", { projectId: id })).toMatchObject({
        state: "unfinished",
        program: null,
        versions: [],
        requirements: [{ outcome: "unmet", reason: "少一行" }],
      });
      await writeFile(`${bench.home(line)}/work/新的.txt`, "刚写\n");
      const now = await ask("projects.changes.read", { projectId: id, version: null });
      expect((now["files"] as { path: string }[]).map(({ path }) => path)).toContain("新的.txt");
      expect(await bench.git(line, "status", "--porcelain")).toMatch(/^\?\? /u);
    });

    it("聊天里：派活那次和做完报告那次的回答挂着这个项目，不相干的回答不挂", async () => {
      bench.answer = (asked) => (ranTool(asked) ? { text: "做好了" } : { run: FIRST });
      bench.check = checker({ look: "cat src/sum.txt" });
      await bench.manage({ action: "view" });
      const line = await bench.open({ done_when: ["能看到三行"] });
      const id = await projectId();
      const answered = () =>
        bench.query<{ id: string; run_id: string }>(
          `SELECT message.id, message.run_id FROM thread_messages message
           JOIN project_runs remembered ON remembered.run_id = message.run_id
           WHERE message.role = 'agent'
           UNION
           SELECT message.id, message.run_id FROM thread_messages message
           JOIN inbox_events event ON event.run_id = message.run_id
           WHERE message.role = 'agent' AND event.subthread_id = ?
             AND event.source_ref LIKE 'result:%'`,
          line,
        );
      await bench.until(() => answered().length === 2);
      const shown = await bench.messageProjects();
      for (const { id: messageId } of answered()) expect(shown.get(messageId)).toEqual([id]);
      const unrelated = bench.query<{ id: string }>(
        `SELECT id FROM thread_messages WHERE role = 'agent' AND run_id = (
           SELECT run_id FROM thread_messages WHERE role = 'owner' ORDER BY sequence LIMIT 1
         )`,
      );
      expect(unrelated).toHaveLength(1);
      expect(shown.has(unrelated[0]?.id ?? "")).toBe(false);
    });

    it("反向：为一件活临时开的联网电脑不算项目，列表里没有，做完报告的那次回答也不挂", async () => {
      bench.answer = () => ({ text: "房租查好了" });
      await bench.online();
      const reported = () =>
        bench.query(
          `SELECT 1 FROM thread_messages message
           JOIN inbox_events event ON event.run_id = message.run_id
           JOIN project_lines line ON line.thread_id = event.subthread_id
           WHERE message.role = 'agent' AND event.source_ref LIKE 'result:%'`,
        );
      await bench.until(() => reported().length === 1);
      expect(await ask("projects.list.read", {})).toMatchObject({ projects: [] });
      expect(await bench.messageProjects()).toEqual(new Map());
    });

    it("正向：命令还没跑完就看得到它已经写出来的字，跑完写明成没成；反向：没在做的时候是空的，密钥不显示", async () => {
      const LIVE = `echo 第一行; echo ${KEY}; until [ -e go ]; do sleep 0.1; done; echo 第二行; exit 3`;
      bench.answer = (asked) => (ranTool(asked) ? { text: "先到这里" } : { run: LIVE });
      const line = await bench.open({});
      const id = await projectId();
      const commands = async () =>
        (await ask("projects.output.read", { projectId: id }))["commands"] as {
          text: string;
          output: string;
          state: string;
        }[];
      const live = await bench.until(async () =>
        (await commands()).find(({ output }) => output.includes("第一行")),
      );
      expect(live.state).toBe("running");
      expect(live.text).toContain("until [ -e go ]");
      expect(JSON.stringify(live)).not.toContain(KEY);
      expect(live.output).not.toContain("第二行");
      expect(
        await ask("projects.line.output.read", { projectId: id, threadId: line }),
      ).toMatchObject({ commands: [{ state: "running" }] });
      await expect(
        ask("projects.line.output.read", { projectId: id, threadId: "thread:somebody-else" }),
      ).rejects.toThrow("payload.threadId");
      bench.answer = () => new Promise(() => {});
      await writeFile(path.join(bench.home(line), "work", "go"), "");
      const ended = await bench.until(async () =>
        (await commands()).find(({ state }) => state !== "running"),
      );
      expect(ended.state).toBe("failed");
      expect(ended.output).toContain("第二行");
      await bench.stop(line);
      await bench.until(async () => (await commands()).length === 0);
    });

    it("反向：没有的项目、没有的版本、别人的登录、别的项目的验收，都查不到", async () => {
      bench.answer = (asked) => (ranTool(asked) ? { text: "做好了" } : { run: FIRST });
      bench.check = checker({ look: "cat src/sum.txt" });
      await returned(await bench.open({ done_when: ["能看到三行"] }));
      const id = await projectId();
      const page = await ask("projects.page.read", { projectId: id });
      const check = (page["requirements"] as { check: object }[])[0]?.check;
      await returned(await bench.open({ project: "另一个", done_when: ["能看到三行"] }));
      const other = (
        (await ask("projects.list.read", {}))["projects"] as { projectId: string }[]
      ).find(({ projectId: found }) => found !== id)?.projectId;
      await expect(ask("projects.page.read", { projectId: "project:none" })).rejects.toThrow(
        "project is not known",
      );
      await expect(ask("projects.changes.read", { projectId: id, version: 9 })).rejects.toThrow(
        "version is not known",
      );
      await expect(ask("projects.check.read", { projectId: other, ...check })).rejects.toThrow(
        "check is not known",
      );
      await expect(ask("projects.list.read", {}, "someone-else")).rejects.toThrow(
        "does not match product scope",
      );
    });
  },
);
