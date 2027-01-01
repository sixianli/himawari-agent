import { readFileSync } from "node:fs";
import {
  CARD_LOCALES,
  checkedCard,
  DEVICE_ACTION_REGISTRY,
  type JsonObject,
} from "@himawari-agent/application";
import { chatSettingsCatalog } from "@himawari-agent/gateway-contracts";
import { describe, expect, it } from "vitest";
import { plainActionTitle } from "../src/production-approval-display.js";
import { PRODUCTION_TOOL_ACTION_ROWS, SPOKEN_ARGUMENTS } from "../src/production-tool-actions.js";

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

const LOCALES = ["zh", "en", "ja"] as const;

interface OfferedTool {
  readonly name: string;
  readonly parameters: { readonly properties?: Readonly<Record<string, unknown>> };
}

function offeredTools(value: unknown): OfferedTool[] {
  if (typeof value !== "object" || value === null) return [];
  const { name, parameters } = value as Partial<OfferedTool>;
  if (typeof name === "string" && parameters !== undefined) return [{ name, parameters }];
  return Object.values(value).flatMap(offeredTools);
}

const offered = ["main-thread-tools.json", "main-thread-tools.coding.json"].flatMap((file) =>
  offeredTools(
    JSON.parse(readFileSync(new URL(`../../../docs/prompts/${file}`, import.meta.url), "utf8")),
  ),
);

describe("[I-261229-wbcy] no program name reaches the owner through what an action is called", () => {
  it("says what a device is asked to do, never the action's program name", () => {
    expect(
      named(
        "device_action",
        { action: "files.find", arguments: { words: ["简历", "面接"] } },
        "zh",
      ),
    ).toBe("在你选的文件夹里找：简历、面接");
    expect(named("device_action", { action: "calendar.delete", arguments: {} }, "zh")).toBe(
      DEVICE_ACTION_REGISTRY.get("calendar.delete")?.title["zh-CN"],
    );
    for (const name of DEVICE_ACTION_REGISTRY.names())
      for (const locale of LOCALES) {
        const shown = named("device_action", { action: name, arguments: {} }, locale);
        expect(shown).not.toContain(name);
        expect(shown).not.toBe(named("device_action", {}, locale));
      }
  });

  it("calls a setting what the settings page calls it", () => {
    const settings = chatSettingsCatalog();
    expect(settings.length).toBeGreaterThan(0);
    for (const { row } of settings)
      for (const locale of LOCALES) {
        const shown = named("settings_change", { setting: row.type }, locale);
        expect(shown).toContain(row.name[locale]);
        expect(shown).not.toContain(row.type);
      }
  });

  it("[reverse] leaves out a name it does not know instead of showing it", () => {
    expect(named("device_action", { action: "toaster.start" }, "zh")).toBe("让设备做一件事");
    expect(named("settings_change", { setting: "toaster.set" }, "zh")).toBe("改 Himawari 的设置");
    expect(named("app_action", { app: "github", tool: "delete_repository" }, "zh")).toBe(
      "用连接的应用做事",
    );
  });

  it("shows only arguments that are words, for every field of every tool the main thread is offered", () => {
    const spoken: readonly string[] = SPOKEN_ARGUMENTS;
    const shownArguments = new Set<string>();
    expect(offered.length).toBeGreaterThan(20);
    for (const { name, parameters } of offered) {
      const row = PRODUCTION_TOOL_ACTION_ROWS.find((entry) =>
        entry.toolIsPrefix ? name.startsWith(entry.tool) : entry.tool === name,
      );
      const keys = Object.keys(parameters.properties ?? {});
      const input = Object.fromEntries(keys.map((key) => [key, `<${key}>`])) as JsonObject;
      for (const locale of LOCALES)
        for (const [, key] of (row?.detail(input, locale) ?? "").matchAll(/<(\w+)>/gu))
          shownArguments.add(key as string);
    }
    expect([...shownArguments].filter((key) => !spoken.includes(key))).toEqual([]);
    expect(shownArguments.size).toBeGreaterThan(5);
  });
});

const ASKING = PRODUCTION_TOOL_ACTION_ROWS.filter(
  ({ authorization, capabilityRef }) => authorization === "owner_scope" && capabilityRef !== null,
);

describe("[I-261229-wbcy][ADR-0450] no card from any tool that can ask shows raw arguments or a program name", () => {
  it("finds the tools that can ask", () => {
    expect(ASKING.length).toBeGreaterThan(10);
  });

  it.each(ASKING.map((row) => [row.tool, row] as const))(
    "%s: a card built from its arguments is put into words in every language",
    (tool, row) => {
      const args: JsonObject = {
        parent: { data_source_id: "2f1c8a30-9b7d-4e55-8c11-0a6f3d2b7e90" },
        pages: [{ properties: { title: "Groceries" } }],
      };
      const names = [tool, row.capabilityRef ?? ""];
      for (const locale of CARD_LOCALES)
        for (const old of [
          { title: "Notion · Create pages", body: JSON.stringify(args, null, 1) },
          { title: row.capabilityRef, body: null },
          { title: null, body: JSON.stringify(args) },
        ]) {
          const instead = { title: plainActionTitle(row, args, locale), locale };
          const card = checkedCard(old, names, instead);
          expect(card.problem).toBeDefined();
          expect(card.title).toBe(instead.title);
          expect(checkedCard(card, names, instead).problem).toBeUndefined();
        }
    },
  );
});
