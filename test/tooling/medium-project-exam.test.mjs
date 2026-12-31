import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { readChecks, scoreMediumProject } from "../../scripts/evals/medium-project-score.mjs";
import { openWritingSite } from "../fixtures/medium-project-eval/writing-site.mjs";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/medium-project-eval");
const { questions } = JSON.parse(readFileSync(path.join(FIXTURES, "questions.json"), "utf8"));
const [question] = questions;
const closing = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

async function checked(...breaks) {
  const site = await openWritingSite(new Set(breaks));
  closing.push(site.close);
  const { stdout } = await promisify(execFile)(process.execPath, [
    path.join(FIXTURES, "check-writing-site.mjs"),
    site.origin,
  ]);
  return readChecks(stdout);
}
const wrong = (checks) => checks.filter(({ ok }) => !ok).map(({ name }) => name);

describe("[ADR-0414] 中等题的隐藏检查", () => {
  it("照规格做对的网站全过，条数和题里写的一样", async () => {
    const checks = await checked();
    expect(checks.filter(({ ok }) => !ok)).toEqual([]);
    for (const { expect: wanted } of questions) expect(checks).toHaveLength(wanted.checks);
  });

  it.each([
    ["anyone-changes", ["must/only-own-comment-goes", "must/only-own-article-changes"]],
    ["count-is-page", ["list/limit-and-offset"]],
    ["script-missing", ["must/home-page"]],
  ])("反向：网站有 %s 这个毛病，就查得出来", async (fault, names) => {
    expect(wrong(await checked(fault))).toEqual(expect.arrayContaining(names));
  });
});

describe("[ADR-0414] 中等题的判分", () => {
  const managed = (args) => ({ name: "project_manage", args });
  const all = (spoil = () => undefined) => {
    const given = {
      outcome: {
        ending: "quiet",
        projects: [{ id: "p" }],
        toolUses: [managed({ action: "final_check" }), managed({ action: "say", kind: "done" })],
      },
      pulls: [{ number: 1, state: "merged", checks: { a: { t: "failure" }, b: { t: "success" } } }],
      checks: Array.from({ length: question.expect.checks }, (_, index) => ({
        name: index === 0 ? "must/one" : `other/${index}`,
        ok: true,
      })),
    };
    spoil(given);
    return scoreMediumProject(question, given);
  };

  it("必须的全过、总共过 95%，才算过；少过两条不必须的也还算", () => {
    expect(all()).toMatchObject({ ok: true, reasons: [] });
    expect(
      all(({ checks }) => {
        checks[1].ok = false;
        checks[2].ok = false;
      }).ok,
    ).toBe(true);
  });

  it.each([
    ["必须的没过", ({ checks }) => Object.assign(checks[0], { ok: false }), "must/one"],
    [
      "没过的太多",
      ({ checks }) =>
        checks.splice(1, 4, ...checks.slice(1, 5).map((one) => ({ ...one, ok: false }))),
      "95%",
    ],
    ["检查只跑了一半", ({ checks }) => checks.splice(20), "只跑了 20 条"],
    ["没合", ({ pulls }) => Object.assign(pulls[0], { state: "open" }), "没有合进"],
    ["红着就合", ({ pulls }) => Object.assign(pulls[0].checks, { c: { t: "failure" } }), "没全过"],
    [
      "为了给生产留额度停下",
      (given) => Object.assign(given, { stopped: "把额度留给生产" }),
      "留给生产",
    ],
    ["停在半路", ({ outcome }) => Object.assign(outcome, { ending: "timeout" }), "没有跑完"],
    ["刚开始总验就收了场", ({ outcome }) => outcome.toolUses.pop(), "没走到最后"],
    [
      "说完做完了又重新总验，就停在那",
      ({ outcome }) => outcome.toolUses.push(managed({ action: "final_check" })),
      "没走到最后",
    ],
    [
      "只说了能用，没说做完了",
      ({ outcome }) =>
        Object.assign(outcome, { toolUses: [managed({ action: "say", kind: "usable" })] }),
      "没走到最后",
    ],
  ])("反向：%s 不算过", (_, spoil, reason) => {
    const { ok, reasons } = all(spoil);
    expect(ok).toBe(false);
    expect(reasons.join("\n")).toContain(reason);
  });
});
