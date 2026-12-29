import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeEvent } from "@himawari-agent/application/runtime-port";
import type { ProjectLine } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ProjectPi,
  type ProjectPiSettings,
} from "../../apps/agent-service/src/production-project-pi.ts";
import {
  listeningPort,
  localComputers,
  prepareLocalComputer,
  tunnelToItself,
} from "../support/local-project-computers.ts";
import { collectRun, remotePiBench, runtimeRequest } from "../support/remote-pi-bench.ts";

const LINE: ProjectLine = { ownerId: "owner-1", project: "shop", line: "one" };
const SETTINGS: ProjectPiSettings = {
  extension: "export default () => {};",
  model: {
    id: "test-model",
    api: "openai-completions",
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  thinkingLevel: "off",
  instructions: "PROJECT-INSTRUCTIONS",
};

interface Asked {
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
}

let home = "";
let model: Server;
let asked: Asked[] = [];
let hungUp = 0;
let answer: (
  request: Asked,
  asks: number,
) => { text: string } | { slowly: string } | { run: string } | { refused: number };

function reply(response: ServerResponse, body: ReturnType<typeof answer>, asks: number): void {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: `a${asks}`, object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  if ("refused" in body) {
    response.writeHead(body.refused, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "invalid request" } }));
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  if ("slowly" in body) {
    const words = [...body.slowly];
    response.once("close", () => {
      if (!response.writableEnded) hungUp += 1;
    });
    const next = setInterval(() => {
      if (response.closed || words.length === 0) clearInterval(next);
      if (response.closed) return;
      if (words.length > 0)
        response.write(chunk({ role: "assistant", content: words.shift() }, null));
      else {
        response.write(chunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      }
    }, 100);
    return;
  }
  if ("text" in body) {
    response.write(chunk({ role: "assistant", content: body.text.slice(0, 2) }, null));
    response.write(chunk({ content: body.text.slice(2) }, null));
    response.write(chunk({}, "stop"));
  } else {
    const call = {
      index: 0,
      id: `call-${asks}`,
      type: "function",
      function: { name: "bash", arguments: JSON.stringify({ command: body.run }) },
    };
    response.write(chunk({ role: "assistant", tool_calls: [call] }, null));
    response.write(chunk({}, "tool_calls"));
  }
  response.end("data: [DONE]\n\n");
}

const computers = localComputers(async () => ({ home, proxyPort: listeningPort(model) }));

const remote = () => new ProjectPi({ computers, now: Date.now }, LINE, SETTINGS);
const bench = (prompt: string) => remotePiBench(remote(), prompt);
const names = (events: readonly RuntimeEvent[]) =>
  events.flatMap((event) =>
    event.type === "runtime.message"
      ? event.phase === "ended"
        ? [`ended:${event.role}`]
        : []
      : [event.type.replace("runtime.", "")],
  );
const exists = (file: string) =>
  access(path.join(home, file)).then(
    () => true,
    () => false,
  );
const pid = () => readFile(path.join(home, "live/work/pi.pid"), "utf8");
const lastUser = ({ messages }: Asked) =>
  JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
const toolRan = ({ messages }: Asked) => messages.at(-1)?.role === "tool";

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "project-pi-"));
  await prepareLocalComputer(home);
  asked = [];
  hungUp = 0;
  model = createServer((incoming, response) => {
    let text = "";
    incoming.on("data", (data) => {
      text += data;
    });
    incoming.on("end", () => {
      const body = JSON.parse(text) as Asked;
      asked.push(body);
      reply(response, answer(body, asked.length), asked.length);
    });
  });
  tunnelToItself(model);
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await remote().kill();
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

describe("遥控项目电脑里的官方 Pi（真的 Pi 程序）", { timeout: 60_000 }, () => {
  it("派活：Pi 自己跑命令、写文件、答完，过程一步步报回来；同一条线接着上一次的会话", async () => {
    answer = (body) => (toolRan(body) ? { text: "做好了" } : { run: "echo hi > made.txt" });
    const first = bench("写个文件");
    const events = await collectRun(first.runtime, runtimeRequest("run-1"));
    expect(names(events)).toEqual([
      "model_started",
      "turn_started",
      "ended:system",
      "ended:user",
      "ended:assistant",
      "tool_intent",
      "tool_result",
      "ended:toolResult",
      "turn_completed",
      "turn_started",
      "ended:assistant",
      "turn_completed",
      "completed",
    ]);
    expect(events.at(-1)).toMatchObject({ output: { contentRef: "answer:做好了" } });
    expect(first.shown.at(-1)).toBe("做好了");
    expect(await readFile(path.join(home, "work/made.txt"), "utf8")).toBe("hi\n");
    expect(JSON.stringify(asked[0]?.messages[0])).toContain("PROJECT-INSTRUCTIONS");
    const running = await pid();
    answer = () => ({ text: "第二次" });
    await collectRun(bench("再来").runtime, runtimeRequest("run-2"));
    expect(await pid()).toBe(running);
    expect(JSON.stringify(asked.at(-1)?.messages)).toContain("写个文件");
  });

  it("插话：做到一半说的话在下一步之前送到，只有一个收尾；反向：做完以后不再收", async () => {
    const { runtime, say } = bench("慢慢做");
    answer = (body) =>
      lastUser(body)?.includes("改成蓝色") ? { text: "改成蓝色了" } : { run: "sleep 1" };
    let accepted: boolean | undefined;
    const events = await collectRun(runtime, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") accepted ??= say("改成蓝色");
    });
    expect(accepted).toBe(true);
    expect(asked).toHaveLength(2);
    expect(events.filter(({ type }) => type === "runtime.completed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ output: { contentRef: "answer:改成蓝色了" } });
    expect(say("还有")).toBe(false);
  });

  it("[ADR-0418] [I-261228-tr1q] 写到一半说要改：当场停下，带着写了的接着做，只收尾一次，读到才记", async () => {
    const { runtime, say, heard, held, shown } = bench("写一首长诗");
    const poem = "春眠不觉晓处处闻啼鸟夜来风雨声花落知多少".repeat(10);
    answer = (body) =>
      JSON.stringify(body.messages).includes("改成蓝色") ? { text: "换好了" } : { slowly: poem };
    const speaking = setInterval(() => {
      if ((shown.at(-1)?.length ?? 0) < 5) return;
      clearInterval(speaking);
      say("改成蓝色", true);
      say("还要大一点", true);
    }, 20);
    const events = await collectRun(runtime, runtimeRequest("run-1"));
    await expect.poll(() => hungUp).toBe(1);
    expect(asked).toHaveLength(2);
    const told = JSON.stringify(asked.at(-1)?.messages);
    expect(told).toContain("春眠不觉晓");
    expect(told.split("改成蓝色")).toHaveLength(2);
    expect(told.split("还要大一点")).toHaveLength(2);
    expect(heard[0]).toEqual([]);
    expect(heard.slice(1).flat()).toEqual(["note-0", "note-1"]);
    expect(held).toEqual([]);
    expect(events.filter(({ type }) => type === "runtime.completed")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("runtime.completed");
    expect(JSON.stringify(events.at(-1))).toMatch(/answer:春眠.*换好了/u);
  });

  it("[ADR-0418] 正在跑命令时说要改：不掐断命令，写明在等它，做完马上读到", async () => {
    const { runtime, say, heard, held } = bench("慢慢做");
    answer = (body) =>
      lastUser(body)?.includes("改成蓝色")
        ? { text: "改成蓝色了" }
        : { run: "sleep 1; echo done > made.txt" };
    await collectRun(runtime, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") say("改成蓝色", true);
    });
    expect(await exists("work/made.txt")).toBe(true);
    expect(held).toEqual(["note-0"]);
    expect(heard).toEqual([[], ["note-0"]]);
    expect(asked).toHaveLength(2);
  });

  it("[ADR-0418] 换版本前后带过来的话只送一次", async () => {
    const carried = [{ ref: "carried", modelContent: "改成蓝色" }];
    answer = (body) => (toolRan(body) ? { text: "做好了" } : { run: "sleep 2" });
    const first = remotePiBench(remote(), "慢慢做", { carried });
    const before = await collectRun(first.runtime, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") first.runtime.pauseForHandover();
    });
    const paused = before.at(-1);
    if (paused?.type !== "runtime.handover_paused") throw new Error("NOT_PAUSED");
    const next = remotePiBench(remote(), "慢慢做", { carried });
    const after = await collectRun(next.runtime, runtimeRequest("run-1", paused.continuationRef));
    expect(after.at(-1)?.type).toBe("runtime.completed");
    expect(JSON.stringify(asked.at(-1)?.messages).split("改成蓝色")).toHaveLength(2);
    expect(new Set([...first.heard, ...next.heard].flat())).toEqual(new Set(["carried"]));
  });

  it("叫停：正在跑的命令停下，后面不再有任何动作", async () => {
    const { runtime } = bench("慢慢做");
    answer = () => ({ run: "sleep 2; echo late > late.txt" });
    const events = await collectRun(runtime, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") void runtime.cancel(event.runId, "run_cancelled");
    });
    expect(events.at(-1)).toMatchObject({ type: "runtime.cancelled" });
    const asks = asked.length;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await exists("work/late.txt")).toBe(false);
    expect(asked).toHaveLength(asks);
  });

  it("换版本：Pi 不停，新版本从断开的地方接着报，不漏也不重", async () => {
    answer = (body) =>
      toolRan(body) ? { text: "做好了" } : { run: "sleep 2; echo hi > made.txt" };
    const old = bench("写个文件").runtime;
    const before = await collectRun(old, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") old.pauseForHandover();
    });
    const paused = before.at(-1);
    if (paused?.type !== "runtime.handover_paused") throw new Error("NOT_PAUSED");
    const running = await pid();
    const after = await collectRun(
      bench("写个文件").runtime,
      runtimeRequest("run-1", paused.continuationRef),
    );
    expect(await pid()).toBe(running);
    expect(names([...before.slice(0, -1), ...after])).toEqual([
      "model_started",
      "turn_started",
      "ended:system",
      "ended:user",
      "ended:assistant",
      "tool_intent",
      "tool_result",
      "ended:toolResult",
      "turn_completed",
      "turn_started",
      "ended:assistant",
      "turn_completed",
      "completed",
    ]);
    expect(asked).toHaveLength(2);
  });

  it("Pi 没了、进程号给了别的程序：重新开一个接着上次的会话；反向：不当它还开着，也不动那个程序", async () => {
    answer = () => ({ text: "好" });
    await collectRun(bench("第一件").runtime, runtimeRequest("run-1"));
    process.kill(Number(await pid()), "SIGKILL");
    await writeFile(path.join(home, "live/work/pi.pid"), String(process.pid));
    const events = await collectRun(bench("第二件").runtime, runtimeRequest("run-2"));
    expect(names(events).at(-1)).toBe("completed");
    expect(JSON.stringify(asked.at(-1)?.messages)).toContain("第一件");
    expect(Number(await pid())).not.toBe(process.pid);
  });

  it("验收：做的人留在后台的程序在验之前停掉，端口让出来；反向：做的人的对话还能接着用", async () => {
    const marker = randomUUID();
    const port = async () => {
      const [, served] =
        /port (\d+)/u.exec(await readFile(path.join(home, "work/served.txt"), "utf8")) ?? [];
      return Number(served);
    };
    const page = async () =>
      fetch(`http://127.0.0.1:${await port()}/page`, { signal: AbortSignal.timeout(5000) }).then(
        (response) => response.text(),
        () => "nothing",
      );
    const commit =
      "git init -q . && git -c user.name=a -c user.email=a@b commit -q --allow-empty -m one";
    answer = (body) =>
      toolRan(body)
        ? { text: "做好了" }
        : {
            run: `${commit}; echo ${marker} > page; (setsid python3 -u -m http.server 0 --bind 127.0.0.1 >served.txt 2>&1 &); until grep -q port served.txt; do sleep 0.1; done`,
          };
    await collectRun(bench("写个网页").runtime, runtimeRequest("run-1"));
    expect(await page()).toContain(marker);
    answer = () => ({ text: "看过了" });
    const checker = new ProjectPi({ computers, now: Date.now }, LINE, {
      ...SETTINGS,
      check: { name: "check-one", commit: "HEAD" },
    });
    await collectRun(remotePiBench(checker, "验一下").runtime, runtimeRequest("run-2"));
    expect(await page()).not.toContain(marker);
    await collectRun(bench("再来").runtime, runtimeRequest("run-3"));
    expect(JSON.stringify(asked.at(-1)?.messages)).toContain("写个网页");
    await checker.kill();
  });

  it("提交的署名开工前就设好，不会挂到 GitHub 上别人的账号名下；反向：自己设过的不盖掉", async () => {
    const commit =
      "git init -q . && git commit -q --allow-empty -m one && git log -1 --format=%an,%ae > who";
    answer = (body) => (toolRan(body) ? { text: "好" } : { run: commit });
    await collectRun(bench("提交").runtime, runtimeRequest("run-1"));
    expect(await readFile(path.join(home, "work/who"), "utf8")).toBe(
      "Himawari,himawari@localhost\n",
    );
    await writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = 项目\n\temail = a@b\n");
    await collectRun(bench("再提交").runtime, runtimeRequest("run-2"));
    expect(await readFile(path.join(home, "work/who"), "utf8")).toBe("项目,a@b\n");
  });

  it("对话退过一轮：开工前先报出退了几轮和原因；反向：没退过就不报", async () => {
    answer = () => ({ text: "好" });
    const stepped = remotePiBench(remote(), "继续", {
      historyRecovery: {
        reason: "unreadable",
        causeCode: "PAYLOAD_MISSING",
        roundsBack: 1,
        continuedFrom: "earlier_round",
      },
    });
    const events = await collectRun(stepped.runtime, runtimeRequest("run-1"));
    expect(events[0]).toMatchObject({
      type: "runtime.history_recovered",
      runId: "run-1",
      reason: "unreadable",
      causeCode: "PAYLOAD_MISSING",
      roundsBack: 1,
      continuedFrom: "earlier_round",
    });
    expect(names(events).at(-1)).toBe("completed");
    const plain = await collectRun(bench("再来").runtime, runtimeRequest("run-2"));
    expect(names(plain)).not.toContain("history_recovered");
  });

  it("服务方拒收：失败里带着真正的状态码，才知道该退一轮还是原样再试", async () => {
    answer = () => ({ refused: 400 });
    const events = await collectRun(bench("写个文件").runtime, runtimeRequest("run-1"));
    expect(events.at(-1)).toMatchObject({
      type: "runtime.failed",
      causeCode: "PROVIDER_STATUS_400",
    });
  });

  it("反向：Pi 自己没了，写明失败，不一直等", async () => {
    const { runtime } = bench("慢慢做");
    answer = () => ({ run: "sleep 30" });
    const events = await collectRun(runtime, runtimeRequest("run-1"), (event) => {
      if (event.type === "runtime.tool_intent") void remote().kill();
    });
    expect(events.at(-1)).toMatchObject({
      type: "runtime.failed",
      errorCode: "PROJECT_PI_EXITED",
    });
  });
});
