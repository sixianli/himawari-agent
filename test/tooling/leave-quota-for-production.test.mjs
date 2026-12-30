import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { EXAM_NOT_TAKEN } from "../../scripts/check-incident-runs.mjs";
import {
  askQuota,
  decideExam,
  sayUsed,
  shareLeftToExams,
  watchQuota,
} from "../../scripts/evals/leave-quota-for-production.mjs";

const repository = path.resolve(import.meta.dirname, "../..");
const script = "scripts/evals/leave-quota-for-production.mjs";
const meter = (percent, status = "ok") => ({ percent, status, resetsAt: "2026-12-28T19:57:00Z" });
const usage = (rolling, weekly, monthly) => ({
  rolling: meter(rolling),
  weekly: meter(weekly),
  monthly: meter(monthly),
});
const servers = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});
const serve = async (answer) => {
  const server = createServer(answer);
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}/usage`;
};

describe("考试给生产留额度 [I-261229-2yxe]", () => {
  it("三档都没用到一半才能考", () => {
    expect(decideExam(usage(49, 49, 49)).allowed).toBe(true);
  });

  it.each([
    ["5 小时", usage(50, 0, 0)],
    ["每周", usage(0, 50, 0)],
    ["每月", usage(0, 0, 50)],
    ["5 小时", { ...usage(0, 0, 0), rolling: meter(10, "rate-limited") }],
  ])("%s 用到一半或已被限住就不考，写明是哪一档", (name, used) => {
    const { allowed, reason } = decideExam(used);
    expect(allowed).toBe(false);
    expect(reason).toContain(`套餐的${name}额度`);
  });

  it.each([
    [undefined],
    [{}],
    [{ rolling: meter(1), weekly: meter(1) }],
    [{ ...usage(1, 1, 1), monthly: { percent: "1", status: "ok" } }],
  ])("REVERSE: 用量缺一档或写法不认识，不当成没用过", (used) => {
    expect(decideExam(used).allowed).toBe(false);
  });

  it("Andy 点头的那一场放宽每周和每月，开考时就把这一题最多用的留出来；过了日子、没写日子都照旧一半", () => {
    const until = "2026-12-31T15:00:00Z";
    const during = shareLeftToExams(until, Date.parse("2026-12-29T03:00:00Z"));
    expect(decideExam(usage(3, 87, 73), during).allowed).toBe(true);
    expect(decideExam(usage(3, 88, 73), during).allowed).toBe(false);
    expect(decideExam(usage(3, 80, 82), during).allowed).toBe(false);
    expect(decideExam(usage(35, 80, 73), during).allowed).toBe(false);
    expect(
      decideExam({ ...usage(0, 0, 0), rolling: meter(1, "rate-limited") }, during).allowed,
    ).toBe(false);
    for (const share of [
      shareLeftToExams(until, Date.parse(until)),
      shareLeftToExams(undefined),
      shareLeftToExams(""),
      shareLeftToExams("以后都行"),
    ])
      expect(decideExam(usage(0, 55, 60), share).allowed).toBe(false);
  });

  describe("考试途中自己看着用量", () => {
    const watchThrough = async (answers) => {
      let asked = 0;
      const told = [];
      const url = await serve((_, response) => {
        const answer = answers[Math.min(asked, answers.length - 1)];
        asked += 1;
        response.statusCode = answer ? 200 : 503;
        response.end(JSON.stringify({ usage: answer ?? {} }));
      });
      const watching = watchQuota("fake-key", {
        url,
        everyMs: 20,
        onReached: (why) => told.push(why),
      });
      await vi.waitFor(() => expect(told.length > 0 || asked > answers.length).toBe(true));
      watching.stop();
      return { reached: watching.reached, told };
    };

    it("没到线就一直考，读不到一两次也不停", async () => {
      const { reached, told } = await watchThrough([
        usage(49, 89, 84),
        undefined,
        undefined,
        usage(49, 89, 84),
        undefined,
        undefined,
        usage(49, 89, 84),
      ]);
      expect(reached).toBeUndefined();
      expect(told).toEqual([]);
    });

    it.each([
      ["5 小时", usage(50, 80, 73)],
      ["每周", usage(3, 90, 73)],
      ["每月", usage(3, 80, 85)],
    ])("REVERSE: %s 到线就停，只说一次，写明是哪一档", async (name, used) => {
      const { reached, told } = await watchThrough([usage(3, 80, 73), used]);
      expect(reached).toContain(`套餐的${name}额度`);
      expect(told).toEqual([reached]);
    });

    it("REVERSE: 连着三次读不到也停", async () => {
      const { reached } = await watchThrough([usage(3, 80, 73), undefined, undefined, undefined]);
      expect(reached).toContain("读套餐用量被拒（503）");
    });
  });

  it("只有真 GitHub 那场能放宽，2027 年 1 月 6 日起不放宽", () => {
    const directory = path.join(repository, ".github/workflows");
    const agreed = readdirSync(directory).flatMap((file) =>
      [
        ...readFileSync(path.join(directory, file), "utf8").matchAll(
          /EVAL_QUOTA_AGREED_UNTIL: (.*)/gu,
        ),
      ].map(([, until]) => ({ file, until: JSON.parse(until) })),
    );
    for (const { file, until } of agreed) {
      expect(file).toBe("project-github-exam.yml");
      expect(Date.parse(until)).toBeLessThanOrEqual(Date.parse("2027-01-05T15:00:00Z"));
    }
  });

  it("带着钥匙去读，读到够就放行；被拒、读不到就不考", async () => {
    const seen = [];
    const good = await serve((request, response) => {
      seen.push(request.headers.authorization);
      response.end(JSON.stringify({ usage: usage(1, 2, 3) }));
    });
    expect((await askQuota("fake-key", { url: good })).allowed).toBe(true);
    expect(seen).toEqual(["Bearer fake-key"]);
    const refused = await serve((_, response) => {
      response.statusCode = 403;
      response.end();
    });
    expect((await askQuota("fake-key", { url: refused })).allowed).toBe(false);
    const silent = await serve(() => {});
    expect((await askQuota("fake-key", { url: silent, timeoutMs: 100 })).allowed).toBe(false);
  });

  it("没有钥匙时脚本以失败结束，考试那一步就不会跑", () => {
    const child = spawnSync(process.execPath, [script], {
      cwd: repository,
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    expect(child.status).toBe(1);
    expect(child.stdout).toContain("EVAL_QUOTA_KEPT_FOR_PRODUCTION");
    expect(child.stderr).not.toContain("::error::");
  });

  it("[I-261230-w2mo] 额度到线才标成“没考”，读不到额度不标；没考就不去查它合进了什么", () => {
    const source = readFileSync(path.join(repository, script), "utf8");
    expect(source).toContain(`EXAM_NOT_TAKEN = "${EXAM_NOT_TAKEN}"`);
    expect(source).toContain("if (!allowed && !unread) console.error(`::error::");
    const { jobs } = parse(
      readFileSync(path.join(repository, ".github/workflows/project-github-exam.yml"), "utf8"),
    );
    expect(jobs.exam.outputs.taken).toContain("steps.quota.outcome == 'success'");
    expect(jobs["check-large-repository"].if).toContain("needs.exam.outputs.taken == 'true'");
  });

  it("每个用套餐钥匙考试的作业，都先读剩余额度再考", () => {
    const directory = path.join(repository, ".github/workflows");
    const exams = readdirSync(directory)
      .filter((file) => file !== "production-ops.yml")
      .flatMap((file) =>
        Object.entries(parse(readFileSync(path.join(directory, file), "utf8")).jobs).map(
          ([name, { steps = [] }]) => ({ name: `${file} ${name}`, steps }),
        ),
      )
      .map(({ name, steps }) => ({
        name,
        steps,
        spends: steps.findIndex((step) =>
          Object.entries(step.env ?? {}).some(
            ([variable, value]) =>
              variable !== "EVAL_QUOTA_KEY" &&
              String(value).includes("secrets.EVAL_OPENCODE_API_KEY"),
          ),
        ),
      }))
      .filter(({ spends }) => spends >= 0);
    expect(exams.length).toBeGreaterThan(4);
    for (const { name, steps, spends } of exams)
      expect(
        steps
          .slice(0, spends + 1)
          .some(
            ({ run, env }) =>
              run?.includes(script) &&
              env?.EVAL_QUOTA_KEY?.includes("secrets.EVAL_OPENCODE_API_KEY"),
          ),
        name,
      ).toBe(true);
  });

  it("[I-261229-2yxe] 考完写明这场让三档各涨了多少，中间重算过就说重算过", () => {
    expect(
      sayUsed({ rolling: 8, weekly: 86, monthly: 76 }, { rolling: 11, weekly: 88, monthly: 77 }),
    ).toContain("5 小时 8% → 11%（涨 3%），每周 86% → 88%（涨 2%），每月 76% → 77%（涨 1%）");
    expect(
      sayUsed({ rolling: 40, weekly: 86, monthly: 76 }, { rolling: 2, weekly: 87, monthly: 76 }),
    ).toContain("5 小时 40% → 2%（中间重算过）");
    expect(decideExam(usage(8, 9, 10)).percents).toEqual({ rolling: 8, weekly: 9, monthly: 10 });
  });

  it("[I-261229-2yxe] 每个用套餐钥匙考试的作业，考完都再读一次用量", () => {
    const directory = path.join(repository, ".github/workflows");
    const missing = [];
    let exams = 0;
    for (const file of readdirSync(directory)) {
      const { jobs } = parse(readFileSync(path.join(directory, file), "utf8"));
      for (const [name, { steps = [] }] of Object.entries(jobs)) {
        const starts = steps.findIndex(({ run }) => run?.trim() === `node ${script}`);
        if (starts < 0) continue;
        exams += 1;
        const spends = steps.findLastIndex((step) =>
          Object.entries(step.env ?? {}).some(
            ([variable, value]) =>
              variable !== "EVAL_QUOTA_KEY" &&
              String(value).includes("secrets.EVAL_OPENCODE_API_KEY"),
          ),
        );
        const reads = steps.findIndex(
          ({ run, if: when }) => run === `node ${script} --used` && when?.includes("always()"),
        );
        if (reads <= Math.max(starts, spends)) missing.push(`${file} ${name}`);
      }
    }
    expect(exams).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });
});
