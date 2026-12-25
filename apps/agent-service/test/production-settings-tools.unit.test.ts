import type { RuntimeToolInvocation } from "@himawari-agent/application";
import { expect, it } from "vitest";
import {
  ProductionSettingsTools,
  SETTINGS_CHANGE_CAPABILITY_REF,
  SETTINGS_LIST_CAPABILITY_REF,
} from "../src/production-settings-tools.js";

const invocation = (
  capabilityRef: string,
  args: RuntimeToolInvocation["arguments"],
): RuntimeToolInvocation => ({
  runId: "run:scheduled" as RuntimeToolInvocation["runId"],
  toolCallId: "call:settings",
  capabilityRef,
  capabilityHandleRef: null,
  arguments: args,
  dataClassification: "private",
});

function setup(signedInSession: string | undefined) {
  const sent: string[] = [];
  const asked: string[] = [];
  const tools = new ProductionSettingsTools({
    gateway: () => ({
      query: async (sessionId, type) => {
        sent.push(`${sessionId} ${type}`);
        return { days: 7 };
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
      authorize: async ({ setting }) => {
        asked.push(setting.row.type);
        return { recentlyAuthenticated: false };
      },
      externalSources: async () => [],
    });
  return { sent, asked, run };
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
