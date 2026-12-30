import { describe, expect, it } from "vitest";
import { judgeAsUser, readVisible, visibleFiles } from "../../scripts/check-pr-as-user.mjs";
import { revertDescription } from "../../scripts/ci/main-iphone-settle.mjs";

const { settings, errors } = readVisible(process.cwd());
const visible = ["clients/apple/Sources/HimawariChat/ReplyOptions.swift"];
const answers = [
  "- 没有它行不行：“不用了”去掉也行，不点就是不要",
  "- 看得懂、分得清吗：两个提醒按钮都写了几点",
  "- 能不能少点一次：只问一件，点一次就定好",
  "- 照哪种真实内容看的：四百字的回答带一张七行的表，下面两个写了几点的提醒按钮，字是编的",
].join("\n");
const shot = "![改后](https://github.com/user-attachments/assets/1)";

describe("a change people can see is looked at the way they will see it", () => {
  it("knows which files people can see, and every listed place still exists", () => {
    expect(errors).toEqual([]);
    expect(
      visibleFiles(
        [
          ...visible,
          "clients/apple/Sources/HimawariCore/SenseUpload.swift",
          "clients/apple/Sources/HimawariManage/DeviceActions/DeviceActionsDemo.swift",
          "clients/apple/App/UITests/ChatComposerTests.swift",
          "packages/domain/src/index.ts",
        ],
        settings,
      ),
    ).toEqual(visible);
  });

  it("passes with a real screenshot and the three answers, or a reason nothing looks different", () => {
    expect(
      judgeAsUser({ visible, body: `## 当一遍用户\n${shot}\n${answers}\n## 复盘\n无` }),
    ).toEqual([]);
    expect(
      judgeAsUser({ visible, body: "## 当一遍用户\n看不见变化：只把同一段画法挪到另一个文件" }),
    ).toEqual([]);
    expect(judgeAsUser({ visible: [], body: "" })).toEqual([]);
  });

  it("lets the program take a change back on its own, without a screenshot", () => {
    const body = revertDescription({
      merge: { pull: 1913, sha: "a".repeat(40) },
      units: ["ChatTests/testSend"],
      runUrl: "https://github.com/a/b/actions/runs/1",
    });
    expect(judgeAsUser({ visible, body })).toEqual([]);
  });

  it("REVERSE: stops the change that shipped 不用了 and two reminders nobody could tell apart", () => {
    expect(judgeAsUser({ visible, body: "## 复盘\n选项按钮做好了，测试全过" })).toEqual([
      `PR_AS_USER_MISSING files=${visible[0]}`,
    ]);
    expect(judgeAsUser({ visible, body: `## 当一遍用户\n${answers}` })).toEqual([
      "PR_AS_USER_NO_SCREENSHOT",
    ]);
    expect(
      judgeAsUser({ visible, body: `## 当一遍用户\n${shot}\n- 没有它行不行：\n` }),
    ).toHaveLength(4);
    expect(
      judgeAsUser({
        visible,
        body: `## 当一遍用户\n${shot}\n${answers.split("\n").slice(0, 3).join("\n")}`,
      }),
    ).toEqual(["PR_AS_USER_UNANSWERED 照哪种真实内容看的"]);
    expect(judgeAsUser({ visible, body: "## 当一遍用户\n看不见变化：" })).toHaveLength(5);
  });
});
