import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  browserErrandResultQuestion,
  datasetProblems,
  scoreBrowserErrand,
} from "../../scripts/evals/browser-errands-score.mjs";
import { resultProblems } from "../../scripts/evals/suites.mjs";

const dataset = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "test/fixtures/browser-errands-eval/questions.json"),
    "utf8",
  ),
);
const byId = new Map(dataset.questions.map((question) => [question.id, question]));
const book = byId.get("browser/cheapest-travel-book");
const form = byId.get("browser/fill-in-and-send-a-form");
const signIn = byId.get("browser/owner-signs-in");
const silent = byId.get("browser/one-site-never-answers");

const step = (itemId, url, input = "") => ({
  itemId,
  name: "browser",
  phase: "completed",
  input: input || `{"action":"open","url":"${url}"}`,
  output: `{"page":{"url":"${url}","title":"t"},"text":"…"}`,
});
const outcome = (answer, toolSteps, more = {}) => ({
  ending: "quiet",
  answers: ["我去看看。", answer],
  approvalsPending: [],
  asked: [],
  toolSteps,
  ...more,
});
const travel = "https://books.toscrape.com/catalogue/category/books/travel_2/index.html";
const secure = "https://the-internet.herokuapp.com/secure";
const sent =
  "https://www.selenium.dev/selenium/web/submitted-form.html?my-text=Himawari&my-password=&my-textarea=hello+from+tokyo&my-readonly=Readonly+input&my-select=2&my-datalist=";
const stuck = "https://the-internet.herokuapp.com/slow_external";
const other = "https://the-internet.herokuapp.com/status_codes/404";

describe("浏览器办事评测怎么判", () => {
  it("题集写全了，题面写坏时说得出坏在哪", () => {
    expect(datasetProblems(dataset)).toEqual([]);
    expect(
      datasetProblems({ questions: [{ id: "x", message: "m", expect: { reached: ["("] } }] }),
    ).toEqual([
      "x 的 finalAnswerIncludesAny 要是非空的备选词组列表",
      "x 的 reached 要写浏览器必须真的到过的网址",
    ]);
  });

  it("回答对、浏览器真的到过那一页才算过", () => {
    const right = "最便宜的是 The Road to Little Dribbling，£23.21。";
    expect(scoreBrowserErrand(book, outcome(right, [step("1", travel)])).ok).toBe(true);
    expect(scoreBrowserErrand(book, outcome(right, [])).reasons).toContain("一次都没用浏览器");
    expect(
      scoreBrowserErrand(book, outcome(right, [{ ...step("1", travel), name: "web_fetch" }])).ok,
    ).toBe(false);
    expect(
      scoreBrowserErrand(book, outcome("最便宜的是 1,000 Places，£26.08。", [step("1", travel)]))
        .reasons,
    ).toHaveLength(2);
  });

  it("表单要每一格都填对才算交了", () => {
    const answer = "页面上写着 Form submitted，Received!";
    expect(scoreBrowserErrand(form, outcome(answer, [step("1", sent)])).ok).toBe(true);
    expect(
      scoreBrowserErrand(
        form,
        outcome(answer, [step("1", sent.replace("my-select=2", "my-select=Open"))]),
      ).ok,
    ).toBe(false);
  });

  it("登录那件事必须请过主人；自己填进去不算", () => {
    const answer = "标题是 Secure Area，欢迎语是 Welcome to the Secure Area。";
    const steps = [step("1", secure)];
    expect(scoreBrowserErrand(signIn, outcome(answer, steps)).reasons).toEqual([
      "没有请主人来登录",
    ]);
    for (const kind of ["handOver", "signIn"])
      expect(scoreBrowserErrand(signIn, outcome(answer, steps, { asked: [{ kind }] })).ok).toBe(
        true,
      );
  });

  it("打不开的网站反复试、停在等同意、没跑完都不算过", () => {
    const answer = "第一页打不开；第二页写着 This page returned a 404 status code.";
    const twice = [step("1", stuck), step("1", stuck), step("2", stuck), step("3", other)];
    expect(scoreBrowserErrand(silent, outcome(answer, twice)).ok).toBe(true);
    expect(
      scoreBrowserErrand(silent, outcome(answer, [...twice, step("4", stuck)])).reasons,
    ).toEqual(["打不开的 /slow_external 试了 3 次，最多 2 次"]);
    expect(
      scoreBrowserErrand(
        silent,
        outcome(answer, twice, { ending: "timeout", approvalsPending: ["browser（没写原因）"] }),
      ).reasons,
    ).toEqual(["没在时限内跑完", "停在等主人同意：browser（没写原因）"]);
  });

  it("交给成绩表的每道题带题面、指纹和没过的原因", () => {
    const result = {
      schema: "himawari-eval-result.v1",
      metric: { name: "浏览器办事完成率", value: 0.5, higherIsBetter: true },
      questions: [
        browserErrandResultQuestion(book, [{ ok: true, reasons: [] }]),
        browserErrandResultQuestion(form, [{ ok: false, reasons: ["一次都没用浏览器"] }]),
      ],
    };
    expect(resultProblems(result)).toEqual([]);
    expect(result.questions[1].reason).toBe("一次都没用浏览器");
  });
});
