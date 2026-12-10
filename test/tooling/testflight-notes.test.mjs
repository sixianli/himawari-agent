import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  changedSinceOutput,
  changeList,
  notesText,
  userVisible,
} from "../../clients/apple/scripts/testflight-notes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

describe("TestFlight 测试内容由上一个包以来新加的“更新内容”自动生成", () => {
  it("读上一个包以来新加的“更新内容”文件，和 App 里显示的同一份", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "testflight-notes-"));
    const json = path.join(dir, "changes.json");
    const script = path.join(repositoryRoot, "clients/apple/scripts/testflight-notes.mjs");
    const run = spawnSync(
      process.execPath,
      [script, "734262869^", "4163978f5", "480", "--json-out", json],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("build 480 新增和修改：");
    expect(run.stdout).toContain("• 选模型和思考深度改成点一下打勾，这一页滚动不再卡");
    const list = JSON.parse(readFileSync(json, "utf8"));
    expect(list.changes).toContainEqual({
      file: "clients/apple/Sources/HimawariManage/Changes/2026-12-10-model-page.txt",
      text: "选模型和思考深度改成点一下打勾，这一页滚动不再卡",
    });
  });

  it("写“无”的改动不进测试内容", () => {
    expect(
      userVisible([
        { file: "a.txt", text: "无" },
        { file: "b.txt", text: "健康页重做" },
      ]),
    ).toEqual([{ file: "b.txt", text: "健康页重做" }]);
  });

  it("每条改动一行，重复的只写一次", () => {
    expect(notesText("479", ["会话页照 Claude iOS 改", "健康页重做", "健康页重做"])).toBe(
      "build 479 新增和修改：\n• 会话页照 Claude iOS 改\n• 健康页重做",
    );
  });

  it("没有用户看得到的改动时写明只是重新出包，不留空", () => {
    expect(notesText("480", [])).toBe("build 480：这次没有改 App 的功能，只是重新出包。");
  });

  it("超过苹果的 4000 字上限时截断", () => {
    const text = notesText(
      "481",
      Array.from({ length: 400 }, (_, i) => `第 ${i} 个改动，写得比较长一些`),
    );
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("每天定时出包：上一个成功出包以后没改 App 就不出", () => {
  it("有 App 改动、或找不到上一个包时出包，并把上一个包的提交传给测试内容", () => {
    expect(changedSinceOutput("abc", "def\n123")).toBe("client=true\nprevious=abc\n");
    expect(changedSinceOutput("", "")).toBe("client=true\nprevious=\n");
  });

  it("上一个包以来没有 App 改动时不出包", () => {
    expect(changedSinceOutput("abc", "")).toBe("client=false\nprevious=abc\n");
  });
});

describe("改动列表的 JSON 格式（App 的“更新内容”和 TestFlight 测试内容同一份数据）", () => {
  it("带格式版本、build 号、提交范围和每条改动的文件和原话", () => {
    expect(
      changeList(479, "640a98a2c", "f0f134179", [
        {
          file: "clients/apple/Sources/HimawariManage/Changes/2026-12-10-chat-page.txt",
          text: "新会话页",
        },
      ]),
    ).toEqual({
      version: 1,
      build: "479",
      from: "640a98a2c",
      to: "f0f134179",
      changes: [
        {
          file: "clients/apple/Sources/HimawariManage/Changes/2026-12-10-chat-page.txt",
          text: "新会话页",
        },
      ],
    });
    expect(changeList(480, "", "abc", []).from).toBeNull();
  });
});
