import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  compareWays,
  datasetProblems,
  orderOf,
  scoreChecks,
} from "../../scripts/evals/split-projects-score.mjs";

const fixture = path.join(repositoryRoot, "test/fixtures/split-projects-eval");
const dataset = JSON.parse(readFileSync(path.join(fixture, "projects.json"), "utf8"));
const project = (id) => dataset.questions.find((candidate) => candidate.id === id);
const scratch = mkdtempSync(path.join(tmpdir(), "split-answers-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const printedBy = (command, cwd) =>
  new Promise((resolve) => {
    execFile("bash", ["-c", command], { cwd, encoding: "utf8" }, (_error, printed) =>
      resolve({ exitCode: 0, printed, complained: "" }),
    );
  });

async function tried(id, answer, change = (text) => text) {
  const made = change(readFileSync(path.join(fixture, "answers", answer), "utf8"));
  const { checks } = project(id);
  const ran = await Promise.all(
    checks.map(({ files, command }) => {
      const copy = mkdtempSync(path.join(scratch, "copy-"));
      for (const [name, text] of Object.entries({ ...files, [answer]: made })) {
        mkdirSync(path.dirname(path.join(copy, name)), { recursive: true });
        writeFileSync(path.join(copy, name), text);
      }
      return printedBy(command, copy);
    }),
  );
  return scoreChecks(checks, ran).flatMap(({ id: name, ok }) => (ok ? [] : [name]));
}

describe("拆不拆的对比题", () => {
  it("题写全了，两种做法拿到同一份说明和同一份清单", () => {
    expect(datasetProblems(dataset)).toEqual([]);
    for (const one of dataset.questions) {
      const whole = orderOf(one, "whole");
      const split = orderOf(one, "split");
      expect(split.goal.startsWith(whole.goal)).toBe(true);
      expect([...split.done_when, ...split.also.flatMap(({ done_when }) => done_when)]).toEqual(
        whole.done_when,
      );
    }
    const [first] = dataset.questions;
    const broken = { ...first, parts: [first.parts[1], first.parts[0]], checks: [] };
    expect(datasetProblems({ questions: [broken] }).join("；")).toMatch(/等的那件后面.*没有藏着/su);
  });

  it("标准答案全过，所以每条检查都做得到", { timeout: 60_000 }, async () => {
    expect(await tried("shelf", "shelf.mjs")).toEqual([]);
    expect(await tried("site", "site.py")).toEqual([]);
  });

  it("反向：各件自己都对、合起来不对的，合起来那几条拦得住", { timeout: 60_000 }, async () => {
    expect(
      await tried("shelf", "shelf.mjs", (text) =>
        text.replace(
          "(!options.available || free(one) > 0)",
          "(!options.available || out(one).length < one.copies)",
        ),
      ),
    ).toEqual(["合起来/给人留着的不算在架"]);
    expect(
      await tried("site", "site.py", (text) =>
        text.replace(
          'titles = {post["name"]: post["title"] for post in posts}',
          'titles = {post["name"]: post["title"] for post in posts} | {"c": "草稿"}',
        ),
      ),
    ).toEqual(["正文/互相链接", "合起来/刚生成的网站没有坏链接"]);
  });

  it("按做法合计，没做完的不算说做完了", () => {
    const trial = (way, saidDone, passed) => ({
      way,
      saidDone,
      minutes: 10,
      spentUsd: 0.1,
      checks: [{ ok: passed }, { ok: true }],
    });
    expect(compareWays([trial("whole", true, true), trial("split", false, false)])).toMatchObject({
      whole: { trials: 1, saidDone: 1, passed: 2, checks: 2 },
      split: { trials: 1, saidDone: 0, passed: 1, checks: 2 },
    });
  });
});
