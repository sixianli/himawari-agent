import type { JsonObject } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { PRODUCTION_TOOL_ACTION_ROWS } from "../src/production-tool-actions.js";

type Locale = "zh" | "en" | "ja";

const named = (name: string, input: JsonObject, locale: Locale) =>
  PRODUCTION_TOOL_ACTION_ROWS.find(({ tool }) => tool === name)?.detail(input, locale);

const label = (input: JsonObject, locale: Locale = "zh") => named("reminder_create", input, locale);

describe("[ADR-0421] a button says when a reminder goes off and who a mail goes to", () => {
  it("tells two wake-up reminders apart by their time", () => {
    expect(label({ text: "起床，去机场赶 CZ6699", due: "2026-12-30T05:35" })).toBe(
      "建提醒 12月30日 05:35: 起床，去机场赶 CZ6699",
    );
    expect(label({ text: "最迟起床时间，赶 CZ6699", due: "2026-12-30 05:50" })).toBe(
      "建提醒 12月30日 05:50: 最迟起床时间，赶 CZ6699",
    );
  });

  it("names the place whose clock it follows, how early it goes off and that it repeats", () => {
    expect(
      label({
        text: "起飞",
        due: "2026-12-30T08:50",
        timeZone: "Asia/Shanghai",
        remindBefore: 30,
      }),
    ).toBe("建提醒 12月30日 中国标准时间 08:50 提前 30 分钟: 起飞");
    expect(label({ text: "妈妈生日", due: "2027-03-02", repeat: "yearly" })).toBe(
      "建提醒 每年 3月2日: 妈妈生日",
    );
    expect(label({ text: "Boarding", due: "2026-12-30T08:50" }, "en")).toBe(
      "Set reminder 12/30 08:50: Boarding",
    );
  });

  it("makes up no time when none was given or it cannot be read", () => {
    expect(label({ text: "买菜" })).toBe("建提醒: 买菜");
    expect(label({ text: "买菜", due: "明天", timeZone: "Nowhere/Land" })).toBe("建提醒: 买菜");
    expect(label({})).toBe("建提醒");
  });

  it("names who a mail goes to, so two mails with one subject differ", () => {
    const mail = (to: string[], locale: Locale = "zh") =>
      named("mail_send", { to, subject: "周四见面" }, locale);
    expect(mail(["tanaka@example.co.jp"])).toBe("发邮件给 tanaka@example.co.jp: 周四见面");
    expect(mail(["a@example.com", "b@example.com"])).toBe(
      "发邮件给 a@example.com, b@example.com: 周四见面",
    );
    expect(mail([])).toBe("发邮件: 周四见面");
  });
});
