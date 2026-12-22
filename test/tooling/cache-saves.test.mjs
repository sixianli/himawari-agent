import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cacheSaveProblems, validateCacheSaves } from "../../scripts/ci/cache-saves.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const directory = path.join(repositoryRoot, ".github/workflows");
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => [name, readFileSync(path.join(directory, name), "utf8")]),
);

const workflow = ({ triggers = "pull_request:", restore = "", save = "", key = "model-1" }) => `
on:
  ${triggers}
jobs:
  rehearse:
    runs-on: ubuntu-24.04
    steps:
${restore}      - uses: actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830
${save}        with:
          path: /tmp/model
          key: ${key}
`;
const restoreStep = (
  id,
) => `      - uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830
${id}        with:
          path: /tmp/model
          key: model-1
`;
const guarded = "steps.model.outputs.cache-hit != 'true'";

describe("往 GitHub 缓存里存东西不浪费共用的 10 GB", () => {
  it("现有的工作流都只在没取到时才存，PR 上不存大家共用的缓存", () => {
    expect(cacheSaveProblems(workflows)).toEqual([]);
  });

  it("上线演练取到了模型还再存一份时拦下，这正是把 CI 报告挤掉的那种写法", () => {
    const before = {
      "deploy-rehearsal.yml": workflow({
        restore: restoreStep(""),
        save: `        if: \${{ always() }}\n`,
      }),
    };
    expect(() => validateCacheSaves(before)).toThrow("CACHE_ROOM_WASTED");
    expect(cacheSaveProblems(before)).toHaveLength(2);
  });

  it("没先取、取的那步没有编号、没按是否取到决定、或者每个 PR 各存一份，都点名原因", () => {
    const reasons = (options) =>
      cacheSaveProblems({ "a.yml": workflow(options) }).map((line) => line.split(": ").at(-1));
    const main = "push:\n    branches: [main]";
    expect(reasons({ triggers: main })).toEqual(["the job never tries to restore this key first"]);
    expect(reasons({ triggers: main, restore: restoreStep("") })).toEqual([
      "the restore step has no id, so nothing can tell whether it hit",
    ]);
    expect(reasons({ triggers: main, restore: restoreStep("        id: model\n") })).toEqual([
      `its if must include ${guarded}`,
    ]);
    expect(
      reasons({
        restore: restoreStep("        id: model\n"),
        save: `        if: \${{ ${guarded} }}\n`,
      }),
    ).toEqual([
      "every pull request would keep its own copy, so its if must include github.event_name != 'pull_request'",
    ]);
    expect(
      reasons({
        restore: restoreStep("        id: model\n"),
        save: `        if: \${{ github.event_name != 'pull_request' && ${guarded} }}\n`,
      }),
    ).toEqual([]);
  });

  it("只给本次运行自己用的缓存可以在 PR 上存；自动存取一体的写法看不出取没取到，不许用", () => {
    expect(
      cacheSaveProblems({
        "ci.yml": workflow({ key: `ci-share-\${{ github.run_id }}-static` }),
      }),
    ).toEqual([]);
    expect(
      cacheSaveProblems({
        "a.yml": workflow({}).replace("actions/cache/save@", "actions/cache@"),
      }),
    ).toEqual([
      "a.yml/rehearse: use actions/cache/restore and actions/cache/save so the save can be guarded",
    ]);
  });
});
