import type { RuntimeToolInvocation } from "@himawari-agent/application";
import {
  promptCatalogEntries,
  TRIAL_ACTION_RECORDED,
  TRIAL_NOTICE,
  TRUSTED_PROMPT_TEXTS,
  trustedPromptTexts,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it, vi } from "vitest";
import { ONLINE_CAPABILITY_REF, type OnlineWorkHooks } from "../src/production-online-work.js";
import {
  ProductionRuntimeTools,
  type ProductionRuntimeToolsOptions,
} from "../src/production-runtime-tools.js";
import {
  PRODUCTION_TOOL_ACTION_ROWS,
  productionToolActionRegistry,
} from "../src/production-tool-actions.js";
import type { ProductionTrials } from "../src/production-trials.js";
import { runtimeToolFixture as fixture, invocation } from "./runtime-tools.fixture.js";

const TRIAL = { threadId: "thread:trial:one", draft: "trial:thread:trial:one" };
const RECORDED = {
  dispatchState: "accepted" as const,
  outcome: "succeeded" as const,
  resultRef: null,
  errorCode: null,
  externalActionId: null,
  modelContent: '{"done":false,"recorded":true}',
};

function trials(inTrial = true) {
  const recordAction = vi.fn<ProductionTrials["recordAction"]>(async () => RECORDED);
  return { of: async () => (inTrial ? TRIAL : undefined), recordAction };
}

type OwnerScope = NonNullable<ProductionRuntimeToolsOptions["ownerScope"]>;
type Subthreads = NonNullable<ProductionRuntimeToolsOptions["subthreads"]>;

describe("[ADR-0369] 试跑里有后果的工具只记下、不真做", () => {
  it("登记表里每个有后果的工具，在试跑里都落在这几种处理之一：只记下、写进草稿、只动自己这个对话", () => {
    const outcomes = new Map<string, readonly string[]>();
    const add = (kind: string, tool: string) =>
      outcomes.set(kind, [...(outcomes.get(kind) ?? []), tool]);
    for (const row of PRODUCTION_TOOL_ACTION_ROWS) {
      if (row.actionKind === "READ" && row.sideEffect === "none") continue;
      if (row.family === "coding") add("草稿", row.tool);
      else if (row.ownThreadOnly) add("自己这个对话", row.tool);
      else if (row.authorization === "owner_scope") add("记下", row.tool);
      else if (row.executor === "capability_handle") add("记下", row.tool);
      else add("没人管", row.tool);
    }
    expect(outcomes.get("没人管") ?? []).toEqual([]);
    expect(outcomes.get("草稿")).toEqual(["write", "edit", "bash"]);
    expect(outcomes.get("自己这个对话")).toEqual([
      "acceptance_report",
      "skill_choice",
      "skill_trial_plan",
      "skill_description",
      "subthread_return",
      "result_board_post",
      "plan_item_create",
      "plan_item_update",
    ]);
    expect(outcomes.get("记下")).toEqual(
      expect.arrayContaining([
        "mail_send",
        "app_action",
        "browser",
        "device_action",
        "memory_create",
        "memory_delete",
        "settings_change",
        "user_notify",
        "reminder_create",
        "rule_create",
        "subthread_open",
        "background_task_start",
      ]),
    );
  });

  async function offered(options: Partial<ProductionRuntimeToolsOptions>) {
    const f = fixture();
    const authorize = vi.fn<OwnerScope["authorize"]>(async () => ({
      decision: "DENY",
      reasonCode: "asked_the_exit",
      alternativesAllowed: false,
    }));
    const tools = new ProductionRuntimeTools({
      ...f.options,
      ownerScope: { authorize },
      ...options,
    });
    await tools.listAuthorized(invocation.runId);
    return { tools, authorize };
  }
  const call = (
    capabilityRef: string,
    args: Record<string, unknown>,
    toolCallId = capabilityRef,
  ): RuntimeToolInvocation => ({
    ...invocation,
    toolCallId,
    capabilityRef,
    capabilityHandleRef: null,
    arguments: args as RuntimeToolInvocation["arguments"],
  });

  it("定提醒、立规则：记下打算做什么，不问授权出口，也不去做；只读的照常真做", async () => {
    const run = vi.fn(async () => ({ done: true }));
    const trial = trials();
    const { tools, authorize } = await offered({
      trials: trial,
      reminders: { run },
      ownerRules: { run },
    });
    const reminder = call("reminder.set", { text: "交周报", due: "2026-11-06T15:00" });
    expect(await tools.execute(reminder)).toMatchObject(RECORDED);
    expect(await tools.execute(call("rule.set", { text: "账单都提醒我" }))).toMatchObject(RECORDED);
    expect(run).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(
      trial.recordAction.mock.calls.map(([run, made, row]) => [run, made.capabilityRef, row?.tool]),
    ).toEqual([
      [TRIAL, "reminder.set", "reminder_create"],
      [TRIAL, "rule.set", "rule_create"],
    ]);
    expect(await tools.execute(call("rule.list", {}))).toMatchObject({ outcome: "succeeded" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(trial.recordAction).toHaveBeenCalledTimes(2);
  });

  it("反向：不是试跑的运行照样走授权出口，一条都不记成试跑动作", async () => {
    const run = vi.fn(async () => ({ done: true }));
    const trial = trials(false);
    const { tools, authorize } = await offered({ trials: trial, reminders: { run } });
    expect(
      await tools.execute(call("reminder.set", { text: "交周报", due: "2026-11-06T15:00" })),
    ).toMatchObject({ outcome: "failed", errorCode: "asked_the_exit" });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(trial.recordAction).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("发信：把收件人和正文交给记录，邮件没有发出去", async () => {
    const sent = vi.fn();
    const trial = trials();
    const { tools, authorize } = await offered({
      trials: trial,
      mailSend: {
        run: (async (_call: unknown, hooks: { authorize: (access: unknown) => Promise<void> }) => {
          await hooks.authorize({
            account: "me@example.com",
            mail: {
              to: ["a@example.com"],
              cc: [],
              subject: "周报",
              body: "这是周报",
              attachments: [],
              inReplyTo: null,
            },
          });
          sent();
          return { value: { sent: true } };
        }) as never,
      },
    });
    expect(await tools.execute(call("owner.mail.send", { to: ["a@example.com"] }))).toMatchObject(
      RECORDED,
    );
    expect(sent).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(trial.recordAction).toHaveBeenCalledTimes(1);
    const shown = await trial.recordAction.mock.calls[0]?.[3]?.display?.();
    expect(shown?.displayTitle).toBe("发邮件给 a@example.com");
    expect(shown?.bodyPreview).toContain("这是周报");
  });

  it("开能上网的电脑：记下打算让它做什么，电脑没有开", async () => {
    const opened = vi.fn();
    const online = {
      run: (async (_call: unknown, hooks: OnlineWorkHooks) => {
        await hooks.sendOut("把这三个网页的价格整理成表", []);
        await hooks.authorize();
        opened();
        return { value: { opened: true } };
      }) as never,
    };
    const args = { action: "start", title: "整理价格" };
    const trial = trials();
    const { tools, authorize } = await offered({ trials: trial, online });
    expect(await tools.execute(call(ONLINE_CAPABILITY_REF, args))).toMatchObject(RECORDED);
    expect(opened).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(
      trial.recordAction.mock.calls.map(([, made, row]) => [made.capabilityRef, row?.tool]),
    ).toEqual([[ONLINE_CAPABILITY_REF, "online_computer"]]);
  });

  it("交回结果只动自己这个对话，照常真做；另开子线程只记下", async () => {
    const run = vi.fn<Subthreads["run"]>(async () => ({ value: { returned: true } }) as never);
    const trial = trials();
    const { tools, authorize } = await offered({
      trials: trial,
      subthreads: {
        run,
        conversation: async () => ({ kind: "subthread" }) as never,
        canOpenSubthreads: async () => true,
      },
    });
    expect(
      await tools.execute(call("owner.subthread.subthread_return", { conclusion: "做完了" })),
    ).toMatchObject({ outcome: "succeeded" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(trial.recordAction).not.toHaveBeenCalled();
    expect(
      await tools.execute(call("owner.subthread.subthread_open", { objective: "再开一个" })),
    ).toMatchObject(RECORDED);
    expect(run).toHaveBeenCalledTimes(1);
    expect(authorize).not.toHaveBeenCalled();
  });

  it("按凭证调用的外部能力和登记表里没有的工具，试跑里都不真做", async () => {
    const trial = trials();
    const { tools } = await offered({ trials: trial });
    expect(await tools.execute(invocation)).toMatchObject(RECORDED);
    expect(await tools.execute(call("owner.unlisted.tool", {}))).toMatchObject(RECORDED);
    expect(trial.recordAction).toHaveBeenCalledTimes(2);
    const outside = trials(false);
    const real = await offered({ trials: outside });
    await expect(real.tools.execute(invocation)).rejects.toThrow();
    expect(outside.recordAction).not.toHaveBeenCalled();
  });

  it("试跑的登记查不到时停下报错，不当成普通运行放行", async () => {
    const run = vi.fn(async () => ({ done: true }));
    const { tools } = await offered({
      reminders: { run },
      trials: {
        of: async () => {
          throw new Error("TRIAL_RECORD_MISSING");
        },
        recordAction: trials().recordAction,
      },
    });
    await expect(
      tools.execute(call("reminder.set", { text: "交周报", due: "2026-11-06T15:00" })),
    ).rejects.toThrow("TRIAL_RECORD_MISSING");
    expect(run).not.toHaveBeenCalled();
  });

  it("只动自己这个对话的标记只能加在只改 Himawari 自己这边的工具上", () => {
    const registry = productionToolActionRegistry();
    const mail = registry.forTool("mail_send");
    if (!mail) throw new Error("mail_send missing");
    expect(() =>
      productionToolActionRegistry([
        { ...mail, tool: "x", capabilityRef: "x", ownThreadOnly: true },
      ]),
    ).toThrow("只动自己这个对话");
  });

  it("试跑的两段说明都在提示词清单里，发给模型时按自己写的固定文字处理，不会被遮掉", () => {
    const written = [TRIAL_NOTICE, TRIAL_ACTION_RECORDED];
    const listed = promptCatalogEntries().map(({ id }) => id);
    expect(listed).toEqual(expect.arrayContaining(written.map(({ id }) => id)));
    const texts = trustedPromptTexts(written);
    expect(texts).toContain(TRIAL_NOTICE.text);
    expect(TRUSTED_PROMPT_TEXTS).toEqual(expect.arrayContaining([...texts]));
  });
});
