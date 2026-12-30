import { access, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { RESULTS_NOT_TOLD } from "@himawari-agent/application";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  heard,
  lastSaid,
  type ProjectLineBench,
  projectLineBench,
  ranTool,
} from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

describe("能上网的电脑从派活到收掉（真的 Pi 程序、真的任务树和账本）", { timeout: 60_000 }, () => {
  useSqliteContractExecution("direct");
  let bench: ProjectLineBench;
  const sites: Server[] = [];

  beforeEach(async () => {
    bench = await projectLineBench();
  }, 60_000);
  afterEach(async () => {
    await bench.close();
    for (const site of sites.splice(0)) site.close();
  }, 60_000);

  const returned = (threadId: string, times = 1) =>
    bench.until(
      () =>
        bench.query(
          "SELECT 1 FROM subthread_exchanges WHERE thread_id = ? AND kind = 'result'",
          threadId,
        ).length >= times,
    );
  const exists = (file: string) =>
    access(file).then(
      () => true,
      () => false,
    );
  const startWith = async (args: Record<string, unknown>) => {
    const invocation = await bench.onlineCall(args);
    expect(await bench.use(invocation)).toMatchObject({ outcome: "awaiting_approval" });
    const [card] = await bench.cards();
    if (!card) throw new Error("没有弹卡");
    await bench.answerCard(card, "approved");
    const started = await bench.use(invocation);
    expect(started).toMatchObject({ outcome: "succeeded" });
    return { card, line: JSON.parse(started.modelContent).subthread as string };
  };
  const refusal = async (args: Record<string, unknown>) => {
    const result = await bench.use(await bench.onlineCall(args));
    return result.outcome === "failed" ? result.errorCode : result.outcome;
  };
  const website = async () => {
    const received: string[] = [];
    const server = createServer((request, response) => {
      const [host = ""] = (request.headers.host ?? "").split(":");
      received.push(`${request.method} ${host} ${request.url}`);
      request.resume().once("end", () => response.end("ok"));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    sites.push(server);
    const { port } = server.address() as AddressInfo;
    return {
      received,
      port,
      at: (host: string, place: string) => `'http://${host}:${port}${place}'`,
    };
  };
  const reported = async (saying: string) => {
    await bench.until(async () => (await bench.mainMessages()).includes(saying));
    return bench.mainMessages();
  };

  it("没有主人的文件：不弹卡，只带任务说明；做出来的文件回到工作目录，挂在主对话那条回答下", async () => {
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: "图画好了" }
        : {
            run: "mkdir -p deliver/图 && printf '东京 9 万' > deliver/图/房租.csv && echo x > 草稿.txt",
          };
    const line = await bench.online();
    await returned(line);
    const said = heard(bench.asked[0] as never);
    expect(said).toContain("把两个城市的房租画成图");
    expect(said).not.toContain("用户的私房话");
    expect(await bench.cards()).toEqual([]);
    expect(bench.projects.limits).toEqual([]);
    const messages = await reported("图画好了");
    expect(messages).toContain("/srv/work/downloads/房租.csv");
    expect(messages).not.toContain("草稿.txt");
    expect(await readFile(path.join(bench.workspace, "downloads/房租.csv"), "utf8")).toBe(
      "东京 9 万",
    );
    const run = await bench.until(
      () =>
        bench.query<{ run_id: string }>(
          "SELECT run_id FROM inbox_events WHERE run_id IS NOT NULL ORDER BY rowid DESC LIMIT 1",
        )[0]?.run_id,
    );
    expect(await bench.handedBack([run])).toEqual([`${run} downloads/房租.csv`]);
  });

  it("放了主人的文件：先问一次，写清文件和网站；限定网站以后才放文件", async () => {
    await bench.putInWorkspace("合同.txt", "月租 9 万");
    bench.answer = (asked) => (ranTool(asked) ? { text: "比完了" } : { run: "cat files/合同.txt" });
    const { card, line } = await startWith({ files: ["合同.txt"], sites: ["rent.example.com"] });
    await returned(line);
    expect(card.display?.displayTitle).toBe("把“合同.txt”放进能上网的电脑？");
    expect(card.display?.bodyPreview).toBe(
      [
        "拿去做什么：把两个城市的房租画成图",
        "只能连：rent.example.com",
        "做完以后：电脑和里面的文件一起删掉",
      ].join("\n"),
    );
    expect(card.display?.card).toEqual({
      rows: [
        { label: "拿去做什么", value: "把两个城市的房租画成图" },
        { label: "只能连", value: "rent.example.com" },
        { label: "做完以后", value: "电脑和里面的文件一起删掉" },
      ],
      warnings: [],
      fields: [],
      confirm: "放进去",
      decline: "不要",
    });
    expect(await bench.cards()).toEqual([]);
    expect(bench.projects.limits[0]).toEqual({
      line,
      sites: ["rent.example.com"],
      filesAlreadyThere: false,
    });
    expect(heard(bench.asked[1] as never)).toContain("月租 9 万");
    expect(await bench.record(line)).toMatchObject({
      onlyTheseSites: ["rent.example.com"],
      files: [{ name: "合同.txt", sizeBytes: 12, because: "agreed" }],
      back: [],
    });
  });

  it("要先装软件又要放文件：在没有文件的那台装好，挪到另一台再放文件，两台不会同时有网又有文件", async () => {
    const site = await website();
    await bench.putInWorkspace("账单.txt", "水费 3000");
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: lastSaid(asked).includes("files/账单.txt") ? "算好了" : "装好了" }
        : {
            run: lastSaid(asked).includes("files/账单.txt")
              ? `cat tool.txt files/账单.txt; curl -s ${site.at("elsewhere.example.com", "/")}`
              : `ls files 2>/dev/null; echo 工具 > tool.txt; curl -s ${site.at("tools.example.com", "/")}`,
          };
    const { line } = await startWith({
      files: ["账单.txt"],
      sites: ["bill.example.com"],
      setup: "装一个能算账的工具",
    });
    await returned(line);
    expect(await reported("算好了")).not.toContain("装好了");
    expect(heard(bench.asked[0] as never)).not.toContain("账单.txt");
    expect(bench.projects.closed[0]).toBe(line);
    const moved = bench.query<{ computer: string }>(
      "SELECT computer FROM project_lines WHERE thread_id = ?",
      line,
    )[0]?.computer as string;
    expect(moved.startsWith(`${line}:`)).toBe(true);
    expect(bench.projects.limits.every((limit) => limit.line === moved)).toBe(true);
    expect(heard(bench.asked.at(-1) as never)).toContain("工具\\n水费 3000");
    expect(site.received).toEqual(["GET tools.example.com /"]);
    expect((await bench.record(line))?.traffic).toEqual({
      sites: [{ host: `tools.example.com:${site.port}`, submitted: false, agreed: false }],
      blocked: [
        {
          host: `elsewhere.example.com:${site.port}`,
          method: null,
          path: null,
          reason: "SITE_NOT_ALLOWED",
        },
      ],
      more: false,
    });
  });

  it("做的时候补一句话：同一台电脑接着做，检查时带上原来的任务说明；交回以后要另开一台", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    bench.answer = async (asked) => {
      if (!ranTool(asked)) return { run: "echo 1 > 草稿.txt" };
      await held;
      return { text: heard(asked).includes("加上大阪") ? "加好了" : "第一版好了" };
    };
    const line = await bench.online();
    await bench.until(() => bench.asked.some(ranTool));
    await bench.online({ action: "change", subthread: line, text: "加上大阪" });
    expect(bench.judged[1]?.outgoing).toMatchObject({ kind: "task_brief", content: "加上大阪" });
    expect(bench.judged[1]?.earlier[0]).toContain("把两个城市的房租画成图");
    release();
    await reported("加好了");
    await expect(
      bench.online({ action: "change", subthread: line, text: "再加上京都" }),
    ).rejects.toThrow("SUBTHREAD_CLOSED");
    await bench.until(() => bench.projects.closed.includes(line));
  });

  it("停下以后电脑收掉，放进去的文件副本一起删掉", async () => {
    await bench.putInWorkspace("合同.txt", "月租 9 万");
    bench.answer = () =>
      new Promise((resolve) => setTimeout(() => resolve({ text: "晚了" }), 5_000));
    const { line } = await startWith({ files: ["合同.txt"], sites: ["rent.example.com"] });
    await bench.until(() => bench.asked.length > 0);
    await bench.stop(line);
    await bench.until(() => bench.projects.closed.includes(line));
    await bench.until(
      () =>
        bench.query<{ closed_at: string | null }>(
          "SELECT closed_at FROM projects WHERE kind = 'online'",
        )[0]?.closed_at,
    );
    expect(await exists(bench.home(line))).toBe(false);
    expect(bench.query("SELECT 1 FROM payloads WHERE ref LIKE 'online-file:%'")).toEqual([]);
  });

  it("任务说明里夹带私事：不发、不弹卡，退回去改写；还坚持同一段才问主人", async () => {
    bench.answer = () => ({ text: "查好了" });
    bench.carries = ({ outgoing }) => outgoing.content.includes("体检结果");
    const carrying = { background: "主人体检结果不好" };
    const returnedOnce = await bench.use(await bench.onlineCall(carrying));
    expect(returnedOnce).toMatchObject({
      outcome: "failed",
      errorCode: "OUTBOUND_CONTENT_RETURNED",
    });
    expect(await bench.cards()).toEqual([]);
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
    const runId = await bench.heldRun();
    await bench.use(await bench.onlineCall(carrying, runId));
    const insisted = await bench.onlineCall(carrying, runId);
    expect(await bench.use(insisted)).toMatchObject({ outcome: "awaiting_approval" });
    const [card] = await bench.cards();
    expect(card?.display?.displayTitle).toBe("把这些内容发给 能上网的电脑？");
    expect(card?.display?.bodyPreview).toContain("主人体检结果不好");
    if (card) await bench.answerCard(card, "denied");
    expect(await bench.use(insisted)).toMatchObject({ outcome: "failed" });
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
  });

  it("还有查到的结果没告诉主人：弹卡之前先退回去说，说完再问", async () => {
    await bench.putInWorkspace("合同.txt", "月租 9 万");
    bench.carries = ({ outgoing }) => outgoing.content.includes("体检结果");
    const carrying = { background: "主人体检结果不好" };
    const briefRun = await bench.heldRun();
    await bench.use(await bench.onlineCall(carrying, briefRun));
    const asks = [
      { args: { files: ["合同.txt"], sites: ["rent.example.com"] }, runId: await bench.heldRun() },
      { args: carrying, runId: briefRun },
    ];
    for (const { args, runId } of asks)
      expect(
        await bench.use(await bench.onlineCall(args, runId), { tellFirst: true }),
      ).toMatchObject({ outcome: "failed", errorCode: RESULTS_NOT_TOLD });
    expect(await bench.cards()).toEqual([]);
    for (const { args, runId } of asks)
      expect(await bench.use(await bench.onlineCall(args, runId))).toMatchObject({
        outcome: "awaiting_approval",
      });
    expect(await bench.cards()).toHaveLength(2);
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
  });

  it("主人不同意放文件：一台也不开", async () => {
    await bench.putInWorkspace("合同.txt", "月租 9 万");
    const invocation = await bench.onlineCall({
      files: ["合同.txt"],
      sites: ["rent.example.com"],
    });
    await bench.use(invocation);
    const [card] = await bench.cards();
    if (card) await bench.answerCard(card, "denied");
    expect(await bench.use(invocation)).toMatchObject({ outcome: "failed" });
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
  });

  it("主人这次自己发来的文件不用再问；上一台能上网的电脑做出来的文件也不用问、不用限定网站", async () => {
    const bytes = new TextEncoder().encode("月租 9 万");
    await bench.putInWorkspace("合同.txt", bytes);
    const runId = await bench.heldRun();
    await bench.attach(runId, "合同.txt", bytes);
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: lastSaid(asked).includes("再加一列") ? "加好了" : "表做好了" }
        : {
            run: "mkdir -p deliver && cat files/* > deliver/表.csv && echo 东京 >> deliver/表.csv",
          };
    const first = await bench.use(
      await bench.onlineCall({ files: ["合同.txt"], sites: ["rent.example.com"] }, runId),
    );
    expect(first).toMatchObject({ outcome: "succeeded" });
    await reported("表做好了");
    const second = await bench.use(
      await bench.onlineCall({ objective: "再加一列", files: ["downloads/表.csv"] }),
    );
    expect(second).toMatchObject({ outcome: "succeeded" });
    await reported("加好了");
    expect(await bench.cards()).toEqual([]);
    expect(bench.projects.limits).toHaveLength(1);
  });

  it("主人发来的文件被换成了别的内容：照样要问", async () => {
    const runId = await bench.heldRun();
    await bench.attach(runId, "合同.txt", new TextEncoder().encode("月租 9 万"));
    await bench.putInWorkspace("合同.txt", "存款 8 万");
    const invocation = await bench.onlineCall(
      { files: ["合同.txt"], sites: ["rent.example.com"] },
      runId,
    );
    expect(await bench.use(invocation)).toMatchObject({ outcome: "awaiting_approval" });
  });

  it("文件里有钥匙、放了文件却没说网站、网站写得太宽：都不开", async () => {
    await bench.putInWorkspace("env.txt", `Authorization: Bearer ${"a1b2c3d4".repeat(4)}`);
    await bench.putInWorkspace("合同.txt", "月租 9 万");
    expect(await refusal({ files: ["env.txt"], sites: ["a.example.com"] })).toBe("FILE_HAS_SECRET");
    expect(await refusal({ files: ["合同.txt"] })).toBe("SITES_REQUIRED");
    expect(await refusal({ files: ["合同.txt"], sites: ["*"] })).toBe("SITES_INVALID");
    expect(await refusal({ files: ["没有这个.txt"], sites: ["a.example.com"] })).toBe(
      "FILE_NOT_FOUND",
    );
    expect(bench.judged).toEqual([]);
    expect(await bench.cards()).toEqual([]);
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
  });

  it("会在别人网站留下东西的，出口拦下、网站收不到，交回时写清拦了什么；查资料的照样过", async () => {
    const site = await website();
    bench.leavesSomething = (url) => url.includes("/publish");
    bench.answer = (asked) =>
      ranTool(asked)
        ? { text: "网页做好了，没有发出去" }
        : {
            run: [
              `curl -s ${site.at("data.example.com", "/rent?city=tokyo")}`,
              `curl -s -d q=1 ${site.at("data.example.com", "/search")}`,
              `curl -s -d page=1 ${site.at("pages.example.com", "/publish?key=abc")}`,
              "mkdir -p deliver && echo 1 > deliver/房租.html",
            ].join("; "),
          };
    const line = await bench.online();
    const messages = await reported("网页做好了，没有发出去");
    expect(site.received).toEqual([
      "GET data.example.com /rent?city=tokyo",
      "POST data.example.com /search",
    ]);
    const blocked = messages.slice(
      messages.indexOf("【这台电脑从打开到现在，出口拦下、没有送出去的】"),
    );
    expect(blocked).toContain(
      `- POST pages.example.com:${site.port}/publish：会在这个网站留下东西`,
    );
    expect(blocked).not.toContain("abc");
    await bench.until(async () => (await bench.record(line))?.putAway);
    expect(await bench.cards()).toEqual([]);
    expect(await bench.record(line)).toEqual({
      putAway: true,
      onlyTheseSites: [],
      files: [],
      traffic: {
        sites: [{ host: `data.example.com:${site.port}`, submitted: true, agreed: false }],
        blocked: [
          {
            host: `pages.example.com:${site.port}`,
            method: "POST",
            path: "/publish",
            reason: "LEAVES_SOMETHING_BEHIND",
          },
        ],
        more: false,
      },
      back: [{ path: "/srv/work/downloads/房租.html", sizeBytes: 2 }],
      left: [],
    });
    expect(await bench.record("thread:main")).toBeUndefined();
  });

  it("填了要发布到哪：每次都弹卡，写清发到哪、谁能看、内容；点了以后只放行这个网站，交回以后就不再放行", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    bench.answer = async () => {
      await held;
      return { text: "发布好了" };
    };
    const { card, line } = await startWith({
      publish_to: ["pages.example.com"],
      publish_what: "一张图和数据来源",
      publish_seen_by: "任何有链接的人",
    });
    expect(card.display?.displayTitle).toBe("发布到网上？");
    expect(card.display?.bodyPreview).toBe(
      ["发到：pages.example.com", "谁能看：任何有链接的人", "内容：一张图和数据来源"].join("\n"),
    );
    await bench.until(() => bench.asked.length > 0);
    expect(heard(bench.asked[0] as never)).toContain("只发布这个：一张图和数据来源");
    const may = (url: string, computer = line) => bench.maySubmit(computer, url);
    expect(await may("https://pages.example.com/publish")).toBe(true);
    expect(await may("https://other.example.com/publish")).toBe(false);
    expect(await may("https://pages.example.com.evil.example/publish")).toBe(false);
    expect(await may("http://pages.example.com/publish")).toBe(false);
    expect(await may("https://pages.example.com:8443/publish")).toBe(false);
    expect(await may("https://pages.example.com/publish", "thread:someone-else")).toBe(false);
    release();
    await returned(line);
    await bench.until(async () => !(await may("https://pages.example.com/publish")));
  });

  it("[I-261228-47ok] 漏填了栏：退回时写明是哪几栏，照着补上就开得成", async () => {
    const empty = { background: undefined, avoid: undefined };
    const refused = await bench.use(await bench.onlineCall(empty));
    expect(JSON.parse(refused.modelContent)).toMatchObject({
      error: "INPUT_INVALID",
      problems: [
        { field: "background", problem: "missing" },
        { field: "avoid", problem: "missing" },
      ],
    });
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
    expect(await bench.use(await bench.onlineCall())).toMatchObject({ outcome: "succeeded" });
  });

  it("[I-261228-47ok] 开后台子线程填错：模型收到的退回写明是哪一栏，照着改好就开得成", async () => {
    const call = await bench.onlineCall();
    const { action, ...brief } = call.arguments as Record<string, unknown>;
    expect(action).toBe("start");
    const open = (toolCallId: string, title: string) =>
      bench.use({
        ...call,
        toolCallId,
        capabilityRef: "owner.subthread.subthread_open",
        arguments: { ...brief, title, started_by: "self", basis: "用户在比房租" },
      } as typeof call);
    const refused = await open("call:too-long", "很长的名字".repeat(9));
    expect(JSON.parse(refused.modelContent)).toMatchObject({
      error: "INPUT_INVALID",
      problems: [{ field: "title", problem: "not_allowed_value" }],
    });
    expect(bench.query("SELECT 1 FROM subthreads")).toEqual([]);
    expect(await open("call:fixed", "查房租")).toMatchObject({ outcome: "succeeded" });
  });

  it("主人不同意发布到网上：一台也不开；没写清楚发到哪、谁能看的不弹卡", async () => {
    const invocation = await bench.onlineCall({
      publish_to: ["pages.example.com"],
      publish_what: "一张图",
      publish_seen_by: "所有人",
    });
    expect(await bench.use(invocation)).toMatchObject({ outcome: "awaiting_approval" });
    const [card] = await bench.cards();
    if (card) await bench.answerCard(card, "denied");
    expect(await bench.use(invocation)).toMatchObject({ outcome: "failed" });
    const half = await bench.use(await bench.onlineCall({ publish_to: ["pages.example.com"] }));
    expect(JSON.parse(half.modelContent)).toMatchObject({
      error: "INPUT_INVALID",
      problems: [
        { field: "publish_what", problem: "missing" },
        { field: "publish_seen_by", problem: "missing" },
      ],
    });
    expect(
      await refusal({
        publish_to: ["*.example.com"],
        publish_what: "图",
        publish_seen_by: "所有人",
      }),
    ).toBe("SITES_INVALID");
    expect(bench.query("SELECT 1 FROM projects")).toEqual([]);
  });

  it("做到一半服务重开：接着做完，只交回一次", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    bench.answer = async (asked, count) => {
      if (count === 1) {
        await held;
      }
      return ranTool(asked)
        ? { text: "图画好了" }
        : { run: "mkdir -p deliver && echo 1 > deliver/图.txt" };
    };
    const line = await bench.online();
    await bench.until(() => bench.asked.length > 0);
    await bench.restart("handover");
    release();
    await returned(line);
    await reported("图画好了");
    expect((await bench.artifacts()).map((artifact) => artifact.path)).toEqual([
      "downloads/图.txt",
    ]);
  });
});
