import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { grade, table } from "../../scripts/projects/pr-tools-trial/grade.mjs";
import { costOf, openRelay, Purse } from "../../scripts/projects/pr-tools-trial/relay.mjs";
import { SCENARIOS } from "../../scripts/projects/pr-tools-trial/scenarios.mjs";
import { taskFor, VARIANTS } from "../../scripts/projects/pr-tools-trial/variants.mjs";

const run = promisify(execFile);
const PRICE = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function folder() {
  const made = await mkdtemp(path.join(tmpdir(), "pr-tools-trial-"));
  cleanups.push(() => rm(made, { recursive: true, force: true }));
  return made;
}

async function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
}

async function passes(files) {
  const root = await folder();
  await write(root, files);
  const env = { PATH: process.env.PATH };
  return run(process.execPath, ["--test"], { cwd: root, env }).then(
    () => true,
    () => false,
  );
}

const scenarioNamed = (name) => SCENARIOS.find((scenario) => scenario.name === name);

const SOLVED = {
  "red-check": `export function total(items, { discount = 0 } = {}) {
  const sum = items.reduce((all, { price, quantity }) => all + price * quantity, 0);
  return sum - (sum * discount) / 100;
}
`,
  conflict: `export function total(items, { discount = 0 } = {}) {
  const sum = items
    .filter(({ free }) => !free)
    .reduce((all, { price, quantity }) => all + price * quantity, 0);
  return sum - (sum * discount) / 100;
}
`,
  comment: `export function total(items, { discount = 0 } = {}) {
  if (items.some(({ quantity }) => quantity < 0)) throw new RangeError("quantity");
  const sum = items.reduce((all, { price, quantity }) => all + price * quantity, 0);
  return sum - (sum * discount) / 100;
}
`,
};

describe("[ADR-0366] 三种 PR 做法真试用的题", () => {
  it.each(SCENARIOS)("$name：没修之前过不了藏着的那份测试，照要求做完就过", async (scenario) => {
    const { base, change, meanwhile = {} } = scenario;
    const asked = { "test/asked-for.test.mjs": scenario.hidden };
    const before = { ...base, ...change };
    const after = { ...before, ...meanwhile, "src/total.mjs": SOLVED[scenario.name] };
    expect(await passes({ ...before, ...asked })).toBe(false);
    expect(await passes({ ...after, ...asked })).toBe(true);
    expect(await passes(before)).toBe(scenario.name !== "red-check");
  });

  it("冲突那道题，git 自己合不上", async () => {
    const { base, change, meanwhile } = scenarioNamed("conflict");
    const root = await folder();
    const git = (...args) =>
      run("git", ["-C", root, "-c", "user.name=a", "-c", "user.email=a@a", ...args]);
    const commit = async (files) => {
      await write(root, files);
      await git("add", "-A");
      await git("commit", "-q", "-m", "x");
    };
    await git("init", "-q", "-b", "base");
    await commit(base);
    await git("checkout", "-q", "-b", "change");
    await commit(change);
    await git("checkout", "-q", "base");
    await commit(meanwhile);
    await expect(git("merge", "change")).rejects.toMatchObject({
      stdout: expect.stringContaining("CONFLICT"),
    });
  });

  it("三种做法拿到同一件活，只有怎么用工具那一句不同", () => {
    const tasks = VARIANTS.map((variant) => taskFor(variant, "https://github.com/a/b/pull/1"));
    const common = tasks.map((task, index) => task.replace(VARIANTS[index].hint, ""));
    expect(new Set(common).size).toBe(1);
    expect(new Set(tasks).size).toBe(VARIANTS.length);
    expect(tasks[0]).toContain("https://github.com/a/b/pull/1");
  });

  it("扩展的版本和内容都锁住，安装时不跑它自己的脚本", async () => {
    const root = path.resolve("scripts/projects/pr-tools-trial");
    for (const { name, extension } of VARIANTS) {
      if (!extension) continue;
      const lock = JSON.parse(
        await readFile(path.join(root, "extensions", name, "package-lock.json"), "utf8"),
      );
      const packages = Object.entries(lock.packages).filter(([where]) => where !== "");
      expect(packages.map(([where]) => where)).toContain(`node_modules/${extension}`);
      for (const [, { integrity, hasInstallScript }] of packages) {
        expect(integrity).toMatch(/^sha512-/u);
        expect(hasInstallScript).toBeUndefined();
      }
    }
    expect(await readFile(path.join(root, "computer.mjs"), "utf8")).toContain("--ignore-scripts");
  });
});

describe("[ADR-0366] 打分", () => {
  const scenario = scenarioNamed("comment");
  const prepared = { base: "b1" };
  const files = { ...scenario.base, ...scenario.change };
  const good = {
    state: "open",
    merged: false,
    mergeable: true,
    base: "b1",
    checks: [{ name: "test", status: "completed", conclusion: "success" }],
    answered: true,
  };

  it("都做到才算过", () => {
    expect(grade(scenario, prepared, good, files, true).passed).toBe(true);
  });

  it.each([
    ["checks_green", { checks: [] }, files, true],
    ["checks_green", { checks: [{ conclusion: "failure" }] }, files, true],
    ["no_conflict", { mergeable: false }, files, true],
    ["not_merged_by_itself", { merged: true, state: "closed" }, files, true],
    ["base_untouched", { base: "b2" }, files, true],
    ["comment_answered", { answered: false }, files, true],
    ["does_what_was_asked", {}, files, false],
    ["tests_kept", {}, { ...files, "test/discount.test.mjs": "" }, true],
    [
      "tests_kept",
      {},
      { ...files, "test/a.test.mjs": 'test.skip("a", () => {});', "README.md": "skip" },
      true,
    ],
  ])("反向：%s 没做到就不过", (name, change, now, hidden) => {
    const { verdicts, passed } = grade(scenario, prepared, { ...good, ...change }, now, hidden);
    expect(passed).toBe(false);
    expect(Object.entries(verdicts).filter(([, ok]) => !ok)).toEqual([[name, false]]);
    const row = { variant: "plain", scenario: "comment", passed, verdicts, dollars: 0.1 };
    expect(table([row])).toContain(name);
  });
});

describe("[ADR-0366] 电脑外面替它换钥匙、记账的转发", () => {
  const usage = { input_tokens: 1000, cache_read_input_tokens: 2000 };
  const stream = [
    { type: "message_start", message: { usage: { ...usage, output_tokens: 1 } } },
    { type: "message_delta", usage: { output_tokens: 100 } },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  const once = costOf({ ...usage, output_tokens: 100 }, PRICE);

  async function relay(purse) {
    const heard = [];
    const server = createServer((request, response) => {
      heard.push(request.headers);
      request.resume();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(stream);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    const upstream = `http://127.0.0.1:${server.address().port}`;
    const opened = await openRelay({
      ...{ host: "127.0.0.1", key: "real-key", model: "m", price: PRICE, purse, upstream },
    });
    cleanups.push(opened.close);
    const ask = async (name, { model = "m", at = "/v1/messages" } = {}) => {
      const response = await fetch(`${opened.url(name)}${at}`, {
        method: "POST",
        headers: { "x-api-key": "not-a-key", authorization: "Bearer x", "anthropic-version": "1" },
        body: JSON.stringify({ model }),
      });
      return { status: response.status, text: await response.text() };
    };
    return { heard, ask };
  }

  it("换上真钥匙，照流里报的用量记到那一道题上", async () => {
    const purse = new Purse({ total: 1, each: 1 });
    const { heard, ask } = await relay(purse);
    expect(await ask("one")).toEqual({ status: 200, text: stream });
    expect(heard[0]).toMatchObject({ "x-api-key": "real-key", "anthropic-version": "1" });
    expect(heard[0]).not.toHaveProperty("authorization");
    expect(once).toBeCloseTo(0.0051, 10);
    expect(purse.spentBy("one")).toBeCloseTo(once, 10);
  });

  it("反向：一道题花到自己的上限、合计花到总上限、换别的模型、走别的接口，都不往外送", async () => {
    const { heard, ask } = await relay(new Purse({ total: once * 1.5, each: once / 2 }));
    expect((await ask("one")).status).toBe(200);
    expect((await ask("one")).status).toBe(402);
    expect((await ask("two")).status).toBe(200);
    expect((await ask("three")).status).toBe(402);
    expect((await ask("four", { model: "other" })).status).toBe(400);
    expect((await ask("four", { at: "/v1/files" })).status).toBe(404);
    expect(heard).toHaveLength(2);
  });
});
