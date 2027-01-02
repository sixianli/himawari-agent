import { describe, expect, it } from "vitest";
import {
  processStep,
  processStepOnOwnerMac,
  processStepWritesWholeFile,
} from "../src/process-step.js";

describe("[ICON-3] step text when the model gave none", () => {
  it.each([
    ["web_search", "zh-CN", {}, "搜索网页"],
    ["web_search", "en", {}, "Searching the web"],
    ["bash", "ja", {}, "コマンド実行"],
    ["authorized_mail_send", "zh-CN", {}, "执行已授权的操作"],
    ["web_search", "fr", {}, "搜索网页"],
    ["web_search", "zh-CN", { query: "东京 天气" }, "搜 东京 天气"],
    ["open_subthread", "zh-CN", { title: "美洲" }, "派出子任务「美洲」"],
    ["open_subthread", "en", { title: "Americas" }, "Starting subtask “Americas”"],
    ["open_subthread", "zh-CN", {}, "派出子任务"],
    ["web_fetch", "zh-CN", { url: "https://www.nhk.or.jp/news/x" }, "打开 nhk.or.jp"],
    ["web_fetch", "zh-CN", { url: "not a url" }, "打开网页"],
    [
      "browser",
      "zh-CN",
      { action: "open", url: "https://www.bilibili.com/" },
      "用浏览器打开 bilibili.com",
    ],
    ["browser", "zh-CN", { action: "hand_over", reason: "要拖滑块验证" }, "请你接手：要拖滑块验证"],
    ["browser", "en", { action: "hand_over" }, "Asking you to take over"],
    ["browser", "zh-CN", { action: "constructor" }, "用浏览器"],
  ])("names %s in %s", (tool, locale, input, text) => {
    expect(processStep(tool, locale, input)?.text).toBe(text);
  });

  it("knows nothing about tools it has no entry for, so the caller shows the real name", () => {
    expect(processStep("restaurant_search", "en")).toBeUndefined();
    expect(processStep("constructor", "en")).toBeUndefined();
  });

  it("keeps long mentions on one short line", () => {
    const text = processStep("open_subthread", "zh-CN", {
      title: `${"长".repeat(60)}\n结尾`,
    })?.text;
    expect(text).toBe(`派出子任务「${"长".repeat(40)}…」`);
  });
});

describe("[ICON-4] a file step names the file and every tool has its own icon", () => {
  it.each([
    ["write", "zh-CN", "reports/广西 7 日行程.pdf", "写 广西 7 日行程.pdf"],
    ["edit", "en", "/tmp/brief.html", "Editing brief.html"],
    ["read", "ja", "notes.md", "notes.md を読む"],
    ["write", "zh-CN", "", "写入文件"],
  ])("names %s in %s for %s", (tool, locale, path, text) => {
    expect(processStep(tool, locale, { path })?.text).toBe(text);
  });

  it("gives subtasks their own icon and never the puzzle or a bare dot", () => {
    expect(processStep("open_subthread", "zh-CN")?.icon).toBe("affiliate");
    expect(processStep("write", "zh-CN")?.icon).toBe("file-pencil");
    for (const tool of ["write", "read", "bash", "recall", "authorized_x", "open_subthread"])
      expect(["puzzle", "point", ""]).not.toContain(processStep(tool, "zh-CN")?.icon);
  });
});

describe("[ICON-6] only a tool that writes a whole file streams its content to the file card", () => {
  it("marks write and nothing else", () => {
    expect(processStepWritesWholeFile("write")).toBe(true);
    expect(processStepWritesWholeFile("edit")).toBe(false);
    expect(processStepWritesWholeFile("read")).toBe(false);
    expect(processStepWritesWholeFile("no_such_tool")).toBe(false);
  });
});

describe("[ICON-7] steps saved under a tool's earlier name still read as that tool", () => {
  it("shows an old open_subthread record like a subthread_open one", () => {
    expect(processStep("open_subthread", "zh-CN", { title: "查天气" })).toEqual(
      processStep("subthread_open", "zh-CN", { title: "查天气" }),
    );
    expect(processStep("recall", "en")).toEqual(processStep("memory_search", "en"));
  });
});

describe("[ICON-8] opening a page on the owner's own Mac says where, without the model's words", () => {
  it.each([
    ["zh-CN", "在你 Mac 上打开 smart-ex.jp"],
    ["en", "Opening smart-ex.jp on your Mac"],
    ["ja", "あなたの Mac で smart-ex.jp を開く"],
  ])("names the site in %s", (locale, text) => {
    const input = { action: "open", browser: "owner", url: "https://smart-ex.jp/login" };
    expect(processStepOnOwnerMac("browser", locale, input)).toBe(text);
  });

  it("[reverse] has nothing to say for a click, a missing address or another tool", () => {
    expect(processStepOnOwnerMac("browser", "zh-CN", { action: "click", ref: "e3" })).toBe(
      undefined,
    );
    expect(processStepOnOwnerMac("browser", "zh-CN", { action: "open", url: "x" })).toBe(undefined);
    expect(
      processStepOnOwnerMac("browser", "zh-CN", { action: "hand_over", url: "https://a.jp" }),
    ).toBe(undefined);
    expect(processStepOnOwnerMac("web_fetch", "zh-CN", { url: "https://a.jp" })).toBe(undefined);
  });
});

describe("[ADR-0413] every step says what the sunflower holds and does", () => {
  it.each([
    ["web_search", {}, "globe.find"],
    ["mail_read", {}, "letter.read"],
    ["browser", { action: "open" }, "window.read"],
    ["browser", { action: "fill" }, "window.edit"],
    ["skill_write", { action: "restore" }, "bulb.rewind"],
    ["authorized_mail_send", {}, "key.run"],
    ["recall", {}, "diary.find"],
    ["device_action", { action: "phone_apps.look_up" }, "mobile.tap"],
    ["device_action", { action: "calendar.create" }, "mobile.run"],
    ["device_action", { action: "describe" }, "mobile.run"],
  ])("%s %j is %s", (tool, input, motion) => {
    expect(processStep(tool, "zh-CN", input)?.motion).toBe(motion);
  });

  it("[reverse] an action the tool does not have, still being written or made up, keeps the tool's own motion", () => {
    expect(processStep("browser", "zh-CN", { action: "fi" })?.motion).toBe("window.read");
    expect(processStep("browser", "zh-CN", { action: "constructor" })?.motion).toBe("window.read");
  });

  it("[reverse] words and icons the model chose never change it", () => {
    const said = { query: "发邮件", activity: "发邮件", activityIcon: "mail" };
    expect(processStep("web_search", "zh-CN", said)?.motion).toBe("globe.find");
  });
});
