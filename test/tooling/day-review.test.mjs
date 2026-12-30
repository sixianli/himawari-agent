import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  charactersWithin,
  checked,
  dayOf,
  KINDS,
  piIn,
  roundText,
} from "../../scripts/operations/day-review.mjs";

const REPOSITORY = path.resolve(import.meta.dirname, "../..");
const OPERATIONS = path.join(REPOSITORY, "scripts/operations");
const PI = path.join(REPOSITORY, "node_modules/@earendil-works/pi-ai");
const CHOSEN = "muse-ember-1.1";
const BEFORE = "deepseek-v4.1-flash";
const TOO_DEAR = "kimi-k3";
const pi = await piIn(PI);
const costOf = (id) => pi.models.getModel("opencode-go", id).cost;
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const said = (role, text, at, internal = false) => ({
  role,
  internal,
  committedAt: `2026-12-26T${at}.000Z`,
  content: { text },
});

const shotRound = {
  id: "run:shot",
  status: "completed",
  createdAt: "2026-12-26T02:00:00.000Z",
  updatedAt: "2026-12-26T02:00:40.000Z",
  inbox: [{ sourceKind: "owner_message" }],
  messages: [
    said("owner", "截图发我", "02:00:00"),
    said("system", "只给模型看的提醒", "02:00:01", true),
    said("agent", "截图发你了。", "02:00:40"),
  ],
  events: [
    { type: "runtime.suspended", occurredAt: "2026-12-26T02:00:10.000Z" },
    { type: "runtime.model_started", occurredAt: "2026-12-26T02:00:35.000Z" },
  ],
  history: [
    {
      message: {
        text: JSON.stringify({
          role: "assistant",
          content: [
            { type: "thinking", thinking: "这段思考不该进材料" },
            { type: "toolCall", id: "call-1", arguments: { action: "screenshot" } },
          ],
        }),
      },
    },
    {
      message: {
        text: JSON.stringify({
          role: "toolResult",
          toolCallId: "call-1",
          content: [{ type: "text", text: "picture kept for the model only" }],
        }),
      },
    },
  ],
  tools: [
    {
      tool_call_id: "call-1",
      tool: "browser",
      outcome: "succeeded",
      duration_ms: 1234,
      occurred_at: "2026-12-26T02:00:09.000Z",
    },
  ],
};
const againRound = {
  id: "run:again",
  status: "completed",
  createdAt: "2026-12-26T02:05:00.000Z",
  updatedAt: "2026-12-26T02:05:03.000Z",
  messages: [said("owner", "没看到截图啊", "02:05:00"), said("agent", "我再发一次。", "02:05:03")],
};
const quietRound = {
  id: "run:quiet",
  status: "completed",
  createdAt: "2026-12-26T01:00:00.000Z",
  updatedAt: "2026-12-26T01:00:03.000Z",
  messages: [said("agent", "没什么要说的", "01:00:03", true)],
};

describe("what the reviewer is given", () => {
  it("shows the buttons the way they were offered, so two that read the same can be caught", () => {
    const offered = {
      ...shotRound,
      history: [
        {
          message: {
            text: JSON.stringify({
              role: "toolResult",
              toolCallId: "call-1",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    offered: true,
                    setId: "set:1",
                    options: [
                      { optionId: "o1", label: "建提醒: 起床赶早班车" },
                      { optionId: "o2", label: "建提醒: 最迟起床时间" },
                      { optionId: "dismiss", label: "不用了" },
                    ],
                  }),
                },
              ],
            }),
          },
        },
      ],
      tools: [{ ...shotRound.tools[0], tool: "reply_options_create" }],
    };
    const text = roundText(offered, "R1");
    expect(text).toContain("按钮：建提醒: 起床赶早班车｜建提醒: 最迟起床时间｜不用了");
    expect(text).not.toContain("步骤：reply_options_create");
    expect(KINDS).toHaveProperty("extra");
  });

  it.each([CHOSEN, BEFORE])(
    "never sends %s more than the cap can pay for, even if every character were a token",
    (id) => {
      const model = pi.models.getModel("opencode-go", id);
      const mostOutput = pi.mostOutputOf(model);
      const characters = charactersWithin({ mostUsd: 0.05, cost: model.cost, mostOutput });
      expect(characters).toBeGreaterThan(90_000);
      expect(pi.costOf(model, characters, mostOutput)).toBeLessThan(0.05);
    },
  );

  it("stops before the length from which every token gets dearer, when going past it breaks the cap", () => {
    const longer = { inputTokensAbove: 100_000, input: 0.5, output: 2.5 };
    const cost = { input: 0.1, output: 0.5, tiers: [longer] };
    const characters = charactersWithin({ mostUsd: 0.05, cost, mostOutput: 24_000 });
    expect(characters).toBeGreaterThan(90_000);
    expect(characters).toBeLessThan(100_000);
  });

  it("REVERSE: finds nothing to send to a model whose answer alone costs more than the cap", () => {
    expect(charactersWithin({ mostUsd: 0.05, cost: costOf(TOO_DEAR), mostOutput: 24_000 })).toBe(0);
  });

  it("shows what was said, each step with its outcome and how long it waited, in order", () => {
    const text = roundText(shotRound, "R1");
    expect(text.split("\n")).toEqual([
      "## R1 12-26 11:00:00 起，共 40 秒，completed，来自 owner_message",
      "[11:00:00] 用户：截图发我",
      '[11:00:09] 步骤：browser succeeded 1.2 秒 参数 {"action":"screenshot"} 结果 picture kept for the model only',
      "[11:00:10] 停下等了 25 秒",
      "[11:00:40] 回答：截图发你了。",
    ]);
  });

  it("REVERSE: leaves out what the owner never saw, and rounds where nothing was shown", () => {
    const day = dayOf([{ runs: [againRound, shotRound] }, { runs: [quietRound, shotRound] }]);
    expect(day.rounds.map(({ name, id }) => [name, id])).toEqual([
      ["R1", "run:shot"],
      ["R2", "run:again"],
    ]);
    expect(day.quiet).toBe(1);
    const text = day.rounds.map((round) => round.text).join("\n");
    expect(text).not.toContain("只给模型看的提醒");
    expect(text).not.toContain("这段思考不该进材料");
    expect(text).not.toContain("没什么要说的");
  });

  it("REVERSE: leaves out jobs and trials that report back, since the owner only reads what comes back", () => {
    const elsewhere = (threadId) => ({ ...againRound, id: `run:${threadId}`, threadId });
    const day = dayOf([
      {
        runs: [
          { ...shotRound, threadId: "thread:065ac9cb" },
          elsewhere("thread:subthread:1"),
          elsewhere("thread:trial:1"),
          elsewhere("thread:trial-bench:1"),
        ],
      },
    ]);
    expect(day.rounds.map(({ id }) => id)).toEqual(["run:shot"]);
    expect(day.jobs).toBe(3);
  });

  it("says when other work was still going at the end of a round, so “still on it” is not taken for an empty promise", () => {
    const longer = (id, threadId) => ({
      ...shotRound,
      id,
      threadId,
      createdAt: "2026-12-26T01:59:00.000Z",
      updatedAt: "2026-12-26T02:01:00.000Z",
    });
    const heading = (others) =>
      dayOf([{ runs: [shotRound, ...others] }])
        .rounds.find(({ id }) => id === shotRound.id)
        .text.split("\n")[0];
    expect(heading([longer("run:other", "thread:main")])).toContain(
      "这一轮结束时还有 1 轮在跑（10:59:00 开始）",
    );
    expect(heading([longer("run:job", "thread:subthread:1")])).toContain("还有 1 轮在跑");
    expect(heading([longer("run:trial", "thread:trial:1")])).not.toContain("在跑");
    expect(heading([])).not.toContain("在跑");
  });

  it("drops the oldest rounds and says so when a day is too long for one look", () => {
    const long = (index) => ({
      ...againRound,
      id: `run:${index}`,
      createdAt: new Date(Date.UTC(2026, 11, 26, 0, index)).toISOString(),
      messages: Array.from({ length: 10 }, () => said("agent", "长".repeat(5000), "02:05:03")),
    });
    const day = dayOf([{ runs: Array.from({ length: 20 }, (_, index) => long(index)) }]);
    expect(day.cut.length).toBeGreaterThan(0);
    expect(day.cut.length + day.rounds.length).toBe(20);
    expect(day.cut[0]).toBe("run:0");
  });
});

describe("what the reviewer says is held against the record", () => {
  const { rounds } = dayOf([{ runs: [shotRound, againRound] }]);
  const entry = {
    rounds: ["R1", "R2"],
    kind: "said_not_done",
    weight: "high",
    what: "说发了截图，用户没看到",
    quote: "没看到 截图啊",
    guess: "",
  };
  const answer = (...found) => `好的：\n${JSON.stringify({ found })}`;

  it("keeps a finding whose words are really there and names the real runs", () => {
    expect(checked(answer(entry), rounds)).toEqual({
      found: [
        {
          runs: ["run:shot", "run:again"],
          kind: "said_not_done",
          weight: "high",
          what: "说发了截图，用户没看到",
          quote: "没看到 截图啊",
          guess: "",
        },
      ],
      dropped: 0,
    });
  });

  it("REVERSE: throws out made-up words, rounds and kinds, and an answer that is not a list", () => {
    const invented = [
      { ...entry, quote: "气死我了" },
      { ...entry, quote: "" },
      { ...entry, rounds: ["R9"] },
      { ...entry, kind: "toString" },
    ];
    expect(checked(answer(...invented), rounds)).toEqual({ found: [], dropped: 4 });
    expect(checked("今天一切正常", rounds)).toBeNull();
    expect(checked('{"found":"none"}', rounds)).toBeNull();
    expect(Object.keys(KINDS)).toContain(entry.kind);
  });
});

const streamed = (events) =>
  events
    .map(({ name, data }) => `${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(data)}\n\n`)
    .join("");

const asResponses = (content) => {
  const item = {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: content, annotations: [] }],
  };
  return streamed(
    [
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      { type: "response.content_part.added", output_index: 0, part: { type: "output_text" } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: content },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          output: [item],
          usage: { input_tokens: 900, output_tokens: 80, total_tokens: 980 },
        },
      },
    ].map((data) => ({ name: data.type, data })),
  );
};

const asCompletions = (content) =>
  streamed([
    { data: { id: "chat_1", choices: [{ index: 0, delta: { role: "assistant", content } }] } },
    {
      data: {
        id: "chat_1",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 900, completion_tokens: 80, total_tokens: 980 },
      },
    },
  ]);

const ROOM = { status: "ok", percent: 74, resetsAt: "2027-01-04T00:00:00Z" };

async function host({
  reply,
  usage = { rolling: ROOM, weekly: { ...ROOM, percent: 89 }, monthly: ROOM },
  runs = [shotRound, againRound],
  chosen = `magpie:opencode-go/${CHOSEN}`,
  lately = [],
}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "day-review-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const asked = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "GET" && request.url === "/inference/go/v1/usage") {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(JSON.stringify({ usage }));
      }
      asked.push({
        url: request.url,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(chunks)),
      });
      const { status = 200, content } = reply;
      if (status !== 200) {
        response.writeHead(status, { "content-type": "application/json" });
        return response.end(JSON.stringify({ error: { message: "refused" } }));
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const answer = request.url.endsWith("/responses") ? asResponses : asCompletions;
      response.end(`${answer(content)}data: [DONE]\n\n`);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));

  const at = (...parts) => path.join(directory, ...parts);
  const release = at("opt/releases/2026-12-30-81d94d42");
  mkdirSync(path.join(release, "bin"), { recursive: true });
  const modules = path.join(release, "lib/himawari-agent/node_modules/@earendil-works");
  mkdirSync(modules, { recursive: true });
  symlinkSync(PI, path.join(modules, "pi-ai"));
  writeFileSync(at("day.json"), JSON.stringify({ runs }));
  const cli = path.join(release, "bin/himawari");
  writeFileSync(
    cli,
    `#!/bin/bash
echo "$*" >> ${JSON.stringify(at("calls"))}
while [[ $# -gt 0 ]]; do
  [[ "$1" == --out ]] && out="$2"
  [[ "$1" == --since ]] && since="$2"
  shift
done
mkdir -p "$out"
if [[ "$since" == 2026-12-26T00:00:00Z ]]; then cp ${JSON.stringify(at("day.json"))} "$out/run-trace.json"; else echo '{"runs":[]}' > "$out/run-trace.json"; fi
echo '{"command":"data.export-run-trace"}'
`,
  );
  chmodSync(cli, 0o755);
  writeFileSync(
    at("unit"),
    `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=${release}/bin/himawari-service\n`,
  );
  writeFileSync(at("runuser"), '#!/bin/bash\nshift 3\nexec "$@"\n');
  chmodSync(at("runuser"), 0o755);
  writeFileSync(
    at("config.json"),
    JSON.stringify({ modelDescriptors: [{ role: "primary", model: "other/x" }] }),
  );
  mkdirSync(at("state/state/data"), { recursive: true });
  const database = new DatabaseSync(at("state/state/data/product.sqlite"));
  database.exec("CREATE TABLE owner_preferences (model_ref TEXT)");
  database.prepare("INSERT INTO owner_preferences VALUES (?)").run(chosen);
  database.exec(
    "CREATE TABLE model_invocation_identities (model_ref TEXT, status TEXT, reserved_at TEXT)",
  );
  for (const [index, { ref, status = "settled" }] of lately.entries())
    database
      .prepare("INSERT INTO model_invocation_identities VALUES (?, ?, ?)")
      .run(ref, status, `2026-12-2${9 - index}T00:00:00.000Z`);
  database.close();

  const operations = at("mirror/scripts/operations");
  mkdirSync(operations, { recursive: true });
  for (const part of ["day-review.sh", "day-review.mjs", "browser-walk"])
    cpSync(path.join(OPERATIONS, part), path.join(operations, part), { recursive: true });
  const settingsFile = path.join(operations, "browser-walk/settings.json");
  const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
  settings.plans = {
    "opencode-go": `http://127.0.0.1:${server.address().port}/inference/go/v1`,
  };
  writeFileSync(settingsFile, JSON.stringify(settings));
  const command = (name, ...args) => expect(spawnSync(name, args).status).toBe(0);
  command(
    "openssl",
    "genpkey",
    "-algorithm",
    "RSA",
    "-pkeyopt",
    "rsa_keygen_bits:2048",
    "-out",
    at("private.pem"),
  );
  command(
    "openssl",
    "pkey",
    "-in",
    at("private.pem"),
    "-pubout",
    "-out",
    path.join(operations, "eval-export.pub.pem"),
  );
  const git = ["-c", "user.name=t", "-c", "user.email=t@t", "-C", at("mirror")];
  command("git", ...git, "init", "--quiet", "--initial-branch=main");
  command("git", ...git, "add", ".");
  command("git", ...git, "commit", "--quiet", "-m", "main");

  const review = (input) =>
    new Promise((resolve) => {
      const child = spawn("bash", [path.join(OPERATIONS, "production-ops.sh"), "day-review"], {
        env: {
          PATH: process.env.PATH,
          HIMAWARI_OPS_PUBLIC_KEY: path.join(operations, "eval-export.pub.pem"),
          HIMAWARI_OPS_NODE: process.execPath,
          HIMAWARI_OPS_INSTALL_ROOT: at("opt"),
          HIMAWARI_OPS_UNIT_PATH: at("unit"),
          HIMAWARI_OPS_RUNUSER: at("runuser"),
          HIMAWARI_OPS_MIRROR: at("mirror"),
          HIMAWARI_OPS_CONFIG: at("config.json"),
          HIMAWARI_OPS_STATE_ROOT: at("state"),
        },
      });
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      child.on("close", (status) => resolve({ status, output }));
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  const opened = (output) => {
    writeFileSync(at("log"), output);
    const plain = spawnSync("bash", [
      path.join(OPERATIONS, "open-ops-diagnostics.sh"),
      at("log"),
      at("private.pem"),
    ]);
    expect(plain.status).toBe(0);
    return JSON.parse(spawnSync("gunzip", ["-c"], { input: plain.stdout }).stdout);
  };
  const calls = () =>
    existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").trim().split("\n") : [];
  return { review, opened, asked, calls };
}

const found = JSON.stringify({
  found: [
    {
      rounds: ["R1"],
      kind: "said_not_done",
      weight: "high",
      what: "说发了截图，用户没看到",
      quote: "没看到截图啊",
      guess: "截图只给了模型",
    },
  ],
});

describe("the nightly look at the day, run the way the production host runs it", () => {
  it("reads all 24 hours, asks the chat model with the exam key, prints only counts and seals the words", async () => {
    const { review, opened, asked, calls } = await host({ reply: { content: found } });
    const { status, output } = await review("exam-key\n2026-12-26T09:00+09:00\n");
    expect(output).toContain('OPS_DAY_REVIEW read {"rounds":2,"quiet":0,"jobs":0,"cut":0}');
    expect(output).toContain(
      'OPS_DAY_REVIEW found {"total":1,"high":1,"dropped":0,"kinds":{"said_not_done":1}}',
    );
    expect(status).toBe(0);
    expect(calls().map((call) => /--since (\S+)/u.exec(call)?.[1])).toEqual(
      Array.from({ length: 8 }, (_, index) =>
        new Date(Date.UTC(2026, 11, 26, index * 3)).toISOString().replace(".000", ""),
      ),
    );
    expect(output).toContain('OPS_DAY_REVIEW quota {"rolling":74,"weekly":89,"monthly":74}');
    expect(output).toMatch(/OPS_DAY_REVIEW model .*"usd":0\.0001\}/u);
    expect(asked).toHaveLength(1);
    expect(asked[0].headers.authorization).toBe("Bearer exam-key");
    expect(asked[0].headers["x-opencode-session"]).toBeTruthy();
    expect(asked[0].url).toBe("/inference/go/openai/v1/responses");
    expect(asked[0].body.model).toBe(CHOSEN);
    expect(asked[0].body.max_output_tokens).toBe(24_000);
    expect(JSON.stringify(asked[0].body)).toContain("你在替一个个人助手");
    expect(JSON.stringify(asked[0].body.input)).toContain("用户：没看到截图啊");
    for (const secret of ["截图", "exam-key"]) expect(output).not.toContain(secret);
    expect(opened(output).found[0]).toMatchObject({ runs: ["run:shot"], quote: "没看到截图啊" });
  }, 60_000);

  it.each([
    ["costs more than the cap", `magpie:opencode-go/${TOO_DEAR}`],
    ["is too new for this release to know", "magpie:opencode-go/came-out-today"],
    ["picks its own model", "magpie:group/himawari-main"],
  ])(
    "still reads the day when the chosen model %s, with the last one that answered here",
    async (_, chosen) => {
      const { review, asked } = await host({
        reply: { content: found },
        chosen,
        lately: [
          { ref: "magpie:opencode-go/minimax-m3", status: "released" },
          { ref: "magpie:jev/jev-1.16" },
          { ref: `magpie:opencode-go/${BEFORE}` },
          { ref: "magpie:opencode-go/glm-5.3-flash" },
        ],
      });
      const { output } = await review("exam-key\n2026-12-26T00:00Z\n");
      expect(output).toContain('OPS_DAY_REVIEW found {"total":1');
      expect(asked.map(({ url, body }) => [url, body.model])).toEqual([
        ["/inference/go/openai/v1/chat/completions", BEFORE],
      ]);
    },
    60_000,
  );

  it.each([
    ["the plan is used up", { reply: { status: 429 } }, "HTTP_429", 1],
    [
      "the answer cannot be read twice in a row",
      { reply: { content: "一切正常" } },
      "ANSWER_UNREADABLE",
      2,
    ],
    [
      "no model that ever answered here is paid by the plan",
      { reply: { content: found }, chosen: "magpie:elsewhere/new-model" },
      "NO_MODEL_CAN_READ_IT",
      0,
    ],
    [
      "the week has reached nine tenths of the plan",
      {
        reply: { content: found },
        usage: { rolling: ROOM, weekly: { ...ROOM, percent: 90 }, monthly: ROOM },
      },
      "QUOTA_KEPT_FOR_CHAT",
      0,
    ],
    ["the quota cannot be read", { reply: { content: found }, usage: {} }, "QUOTA_UNREADABLE", 0],
    [
      "the only model there is costs more than the cap",
      { reply: { content: found }, chosen: `magpie:opencode-go/${TOO_DEAR}` },
      "NO_MODEL_CAN_READ_IT",
      0,
    ],
  ])(
    "REVERSE: says it was not done, never that the day was fine, when %s",
    async (_, setup, reason, times) => {
      const { review, asked } = await host(setup);
      const { status, output } = await review("exam-key\n2026-12-26T00:00Z\n");
      expect(output).toContain(`OPS_DAY_REVIEW not_done {"reason":"${reason}"`);
      expect(output).not.toContain("OPS_DAY_REVIEW found");
      expect(output).not.toContain("OPS_SEALED_BEGIN");
      expect(status).toBe(0);
      expect(asked).toHaveLength(times);
    },
    60_000,
  );

  it("REVERSE: refuses a mistyped time before reading anything", async () => {
    const { review, calls } = await host({ reply: { content: found } });
    const { status, output } = await review("exam-key\nyesterday\n");
    expect(status).toBe(64);
    expect(output).toContain("OPS_REFUSED DAY_REVIEW_AT_INVALID");
    expect(calls()).toEqual([]);
  }, 60_000);
});
