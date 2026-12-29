import type { RuntimeToolInvocation } from "@himawari-agent/application";
import { expect, it } from "vitest";
import {
  ProductionSettingsTools,
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_LIST_CAPABILITY_REF,
  type SettingsAccess,
  settingsToolDescriptors,
} from "../src/production-settings-tools.js";

const invocation = (
  capabilityRef: string,
  args: RuntimeToolInvocation["arguments"],
): RuntimeToolInvocation => ({
  runId: "run:scheduled" as RuntimeToolInvocation["runId"],
  toolCallId: "call:settings",
  capabilityRef,
  arguments: args,
  dataClassification: "private",
});

function setup(
  signedInSession: string | undefined,
  current: Readonly<Record<string, unknown>> = { days: 7 },
) {
  const sent: string[] = [];
  const shown: SettingsAccess["ability"][] = [];
  const asked: string[] = [];
  const tools = new ProductionSettingsTools({
    gateway: () => ({
      query: async (sessionId, type) => {
        sent.push(`${sessionId} ${type}`);
        return current;
      },
      command: async ({ sessionId, type }) => {
        sent.push(`${sessionId} ${type}`);
      },
    }),
    records: { read: async () => undefined, write: async () => undefined },
  });
  const run = (call: RuntimeToolInvocation) =>
    tools.run(call, {
      sessionId: async () => signedInSession,
      authorize: async ({ setting, ability }) => {
        asked.push(setting.row.type);
        shown.push(ability);
        return { recentlyAuthenticated: false };
      },
      externalSources: async () => [],
    });
  return { sent, asked, shown, run };
}

const change = invocation(SETTINGS_CHANGE_CAPABILITY_REF, {
  setting: "approval.allowance.days.set",
  values: { days: 14 },
});

it("[ADR-0315] a run without the owner's signed-in session cannot read or change settings, and nothing is asked or sent", async () => {
  const s = setup(undefined);
  await expect(s.run(change)).rejects.toMatchObject({ code: "SETTINGS_NO_SESSION" });
  await expect(s.run(invocation(SETTINGS_LIST_CAPABILITY_REF, {}))).rejects.toMatchObject({
    code: "SETTINGS_NO_SESSION",
  });
  expect(s.asked).toEqual([]);
  expect(s.sent).toEqual([]);
});

it("[ADR-0315] a change asked for in chat goes through the gateway as the session that sent the message", async () => {
  const s = setup("session:owner-phone");
  await s.run(change);
  expect(s.asked).toEqual(["approval.allowance.days.set"]);
  expect(s.sent).toContain("session:owner-phone approval.allowance.days.set");
  expect(s.sent.every((entry) => entry.startsWith("session:owner-phone "))).toBe(true);
});

it("[ADR-0374] once a setting took hold the model is told not to keep it as a standing request too, and hears nothing of the kind when it did not", async () => {
  const s = setup("session:owner-phone");
  const took = await s.run(
    invocation(SETTINGS_CHANGE_CAPABILITY_REF, {
      setting: "approval.allowance.days.set",
      values: { days: 7 },
    }),
  );
  expect(took).toMatchObject({ confirmed: true });
  expect(JSON.stringify(took)).toContain("不要再用 memory_create 存一条意思一样的规矩");
  const refused = await s.run(change);
  expect(refused).toMatchObject({ confirmed: false });
  expect(JSON.stringify(refused)).not.toContain("memory_create");
});

it("[ADR-0374][ADR 0370] whether to ask first is changed per ability: the card names the thing and the device, and a choice that is not offered is refused before anyone is asked", async () => {
  const [list, changeTool] = settingsToolDescriptors();
  expect(JSON.stringify(list)).toContain("替用户做的每件事是直接做、先问用户还是不许");
  expect(JSON.stringify(changeTool)).toContain("每一样、每台设备上的都改到");
  const ability = (action: string, zh: string, choices: readonly string[]) => ({
    abilityId: `dev_a:${action}`,
    deviceName: "小葵",
    title: { "zh-CN": zh, en: action, ja: action },
    choice: "ask",
    choices,
  });
  const s = setup("session:owner-phone", {
    abilities: [
      ability("calendar.create", "新建日程", ["do", "ask", "never"]),
      ability("calendar.delete", "删除日程", ["ask", "never"]),
    ],
  });
  const allow = (action: string) =>
    s.run(
      invocation(SETTINGS_CHANGE_CAPABILITY_REF, {
        setting: "device.ability.set",
        values: { abilityId: `dev_a:${action}`, choice: "do" },
      }),
    );
  await expect(allow("calendar.delete")).rejects.toMatchObject({ code: "SETTINGS_REJECTED" });
  expect(s.asked).toEqual([]);
  await allow("calendar.create");
  expect(s.shown).toMatchObject([
    { name: { zh: "新建日程（小葵）" }, before: { zh: "先问我" }, after: { zh: "直接做" } },
  ]);
});

it("[I-261229-kwek] when nothing in the settings covers what the user asked for, the model is told it is not done, not to keep it as a standing request and not to promise there will be no more cards", async () => {
  const s = setup("session:owner-phone");
  const listed = JSON.stringify(await s.run(invocation(SETTINGS_LIST_CAPABILITY_REF, {})));
  expect(listed).toContain("找不到对应的一项，就是没有改成");
  expect(listed).toContain("不要改用 memory_create 存成规矩");
  expect(listed).toContain("不要答应以后不弹、不问");
  await expect(
    s.run(
      invocation(SETTINGS_CHANGE_CAPABILITY_REF, {
        setting: "file.write.ask.set",
        values: { ask: false },
      }),
    ),
  ).rejects.toMatchObject({
    code: "SETTINGS_UNKNOWN",
    message: expect.stringContaining("不要答应以后会照做"),
  });
});
