import { describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITY_TABLE,
  CLIENT_GATEWAY_MESSAGE_TYPES,
  CLIENT_GATEWAY_SCHEMAS,
  CLIENT_GATEWAYS,
  CLIENT_PAGE_TABLE,
  CLIENT_RESPONSE_ONLY_TYPES,
  ContractValidationError,
  findClientCapability,
  requiredClientTier,
} from "../src/index.ts";

function kindErrorPath(gateway: (typeof CLIENT_GATEWAYS)[number], type: string, kind: string) {
  const { schemaVersion, schema } = CLIENT_GATEWAY_SCHEMAS[gateway];
  try {
    schema.parse({ schemaVersion, kind, type });
  } catch (error) {
    if (error instanceof ContractValidationError) return error.path;
    throw error;
  }
  return null;
}

describe("[第11批] 客户端能力表", () => {
  for (const gateway of CLIENT_GATEWAYS) {
    it(`${gateway} 的每种请求类型都登记了一次，回应类型都不登记`, () => {
      const registered = CLIENT_CAPABILITY_TABLE.filter((entry) => entry.gateway === gateway).map(
        (entry) => entry.type,
      );
      expect(new Set(registered).size).toBe(registered.length);
      const responses = CLIENT_RESPONSE_ONLY_TYPES[gateway];
      expect(registered.filter((type) => responses.includes(type))).toEqual([]);
      expect([...registered, ...responses].sort()).toEqual(
        [...CLIENT_GATEWAY_MESSAGE_TYPES[gateway]].sort(),
      );
    });
  }

  it("登记的 kind 和网关契约里的一致", () => {
    for (const entry of CLIENT_CAPABILITY_TABLE) {
      expect(kindErrorPath(entry.gateway, entry.type, entry.kind), entry.type).not.toBe("$.kind");
      const other = entry.kind === "query" ? "command" : "query";
      expect(kindErrorPath(entry.gateway, entry.type, other), entry.type).toBe("$.kind");
    }
  });

  it("手机上不做的写了原因，能收紧的只在要面容的命令上", () => {
    for (const entry of CLIENT_CAPABILITY_TABLE) {
      if (entry.tier === "not_on_phone") expect(entry.reason?.length ?? 0).toBeGreaterThan(0);
      else expect(entry.reason).toBeUndefined();
      if (entry.tightenPayload) {
        expect(entry.kind).toBe("command");
        expect(entry.tier).toBe("change");
      }
    }
  });

  it("对话里能撤回的日常操作只用设备密钥，让它停下算收紧，永久删除仍要面容", () => {
    expect(findClientCapability("thread-v3", "thread.pin")?.tier).toBe("routine");
    expect(findClientCapability("thread-v3", "thread.trash")?.tier).toBe("routine");
    expect(findClientCapability("thread-v3", "thread.run.cancel")?.tier).toBe("tighten");
    expect(findClientCapability("thread-v3", "thread.background.stop")?.tier).toBe("tighten");
    expect(findClientCapability("thread-v3", "thread.message.submit")?.tier).toBe("not_on_phone");
    expect(findClientCapability("thread-v3", "thread.delete_permanently")?.tier).toBe("change");
  });

  it("点选项和回应同意卡片本身不要面容，需要面容的由服务器按动作本身的风险再要求", () => {
    expect(findClientCapability("thread-v3", "thread.option.choose")?.tier).toBe("routine");
    expect(findClientCapability("v2", "approval.respond")?.tier).toBe("tighten");
    expect(findClientCapability("v2", "approval.allowance.set")?.tier).toBe("change");
  });

  it("Himawari 自己这边、能撤回的主动、偏好和设备改名不要面容，仍写审计", () => {
    for (const type of [
      "proactive.insight.respond",
      "proactive.decision.rate",
      "proactive.audit.respond",
      "proactive.review.rate",
      "proactive.review.checkup",
      "proactive.settings.set",
      "proactive.source.settings.set",
      "suggestion.respond",
      "reflection.configure",
      "improvement.review",
      "owner.preferences.set",
      "quiet_hours.set",
      "device.rename",
    ])
      expect(findClientCapability("v2", type)?.tier, type).toBe("tighten");
    expect(findClientCapability("v2", "device.revoke")?.tier).toBe("change");
    expect(findClientCapability("v2", "perception.settings.change")?.tier).toBe("change");
  });

  it("只有让 Himawari 收集得更少的那个值算收紧，往回打开要面容", () => {
    const memory = findClientCapability("v2", "memory.settings.set");
    expect(memory && requiredClientTier(memory, { capturePaused: true })).toBe("tighten");
    expect(memory && requiredClientTier(memory, { capturePaused: false })).toBe("change");
    expect(memory && requiredClientTier(memory, { capturePaused: "true" })).toBe("change");
    expect(memory && requiredClientTier(memory, { capturePaused: true, extra: true })).toBe(
      "change",
    );
    const push = findClientCapability("v2", "push.kind.set");
    expect(push && requiredClientTier(push, { kind: "reminder", enabled: false })).toBe("tighten");
    expect(push && requiredClientTier(push, { kind: "run", enabled: true })).toBe("change");
    expect(push && requiredClientTier(push, { kind: "run" })).toBe("change");
    expect(push && requiredClientTier(push, { enabled: false })).toBe("change");
    expect(push && requiredClientTier(push, { kind: "run", enabled: "false" })).toBe("change");
    expect(push && requiredClientTier(push, { kind: "run", enabled: null })).toBe("change");
    expect(push && requiredClientTier(push, { kind: "run", enabled: false, extra: false })).toBe(
      "change",
    );
    expect(memory?.tightenOpenKeys).toBeUndefined();
    const rule = findClientCapability("v2", "memory.rule.respond");
    expect(rule && requiredClientTier(rule, {})).toBe("change");
    const takeBack = findClientCapability("v2", "approval.allowance.revoke");
    expect(takeBack && requiredClientTier(takeBack, { allowanceId: "allowance:a" })).toBe(
      "tighten",
    );
    const give = findClientCapability("v2", "approval.allowance.set");
    expect(give && requiredClientTier(give, {})).toBe("change");
  });

  it("别的 agent 送来的记忆整批不要、不让项目笔记进来算收紧，留下任何一条或字段不对就算改", () => {
    const tier = (type: string, payload: unknown) => {
      const entry = findClientCapability("v2", type);
      return entry && requiredClientTier(entry, payload);
    };
    const batch = { connectionId: "conn-a", through: 9, total: 3, except: [] };
    const respond = (payload: unknown) => tier("memory.external.respond", payload);
    expect(respond({ ...batch, keep: false })).toBe("tighten");
    expect(respond({ ...batch, keep: true })).toBe("change");
    expect(respond({ ...batch, keep: true, except: ["a", "b"] })).toBe("change");
    expect(respond({ ...batch, keep: false, extra: 1 })).toBe("change");
    expect(respond({ keep: false })).toBe("change");
    expect(respond({})).toBe("change");
    expect(respond(null)).toBe("change");
    const project = { connectionId: "conn-a", projectId: "proj-a" };
    const decide = (payload: unknown) => tier("memory.mcpSync.projectDecide", payload);
    expect(decide({ ...project, approve: false })).toBe("tighten");
    expect(decide({ ...project, approve: true })).toBe("change");
    expect(decide({ approve: false })).toBe("change");
  });

  it("[ADR 0370] 一样能力改成先问或不许算收紧，改成直接做要面容", () => {
    const entry = findClientCapability("v2", "device.ability.set");
    const tier = (payload: unknown) => entry && requiredClientTier(entry, payload);
    const abilityId = "dev_a:calendar.create";
    expect(tier({ abilityId, choice: "ask" })).toBe("tighten");
    expect(tier({ abilityId, choice: "never" })).toBe("tighten");
    expect(tier({ abilityId, choice: "do" })).toBe("change");
    expect(tier({ abilityId, choice: "whatever" })).toBe("change");
    expect(tier({ abilityId, choice: ["ask"] })).toBe("change");
    expect(tier({ choice: "ask" })).toBe("change");
    expect(tier({ abilityId, choice: "ask", extra: true })).toBe("change");
  });

  it("设备管理、导出和登录设备的登记档位", () => {
    const tiers = (type: string) => findClientCapability("v2", type)?.tier;
    for (const type of [
      "device.list.read",
      "server.status.read",
      "developer.screen.read",
      "login.devices.read",
      "files.list.read",
      "files.versions.read",
      "data.export.status.read",
      "home.read",
    ])
      expect(tiers(type), type).toBe("read");
    for (const type of [
      "device.revoke",
      "login.device.revoke",
      "login.devices.revoke_others",
      "data.export.start",
    ])
      expect(tiers(type), type).toBe("change");
    expect(tiers("data.export.cancel")).toBe("routine");
    expect(tiers("timers.change")).toBe("routine");
  });

  it("正文还带别的设置的开关整个算改，暂停提醒用只有方向的单独类型", () => {
    const settings = findClientCapability("v2", "proactive.settings.set");
    expect(settings?.tier).toBe("tighten");
    expect(settings?.tightenPayload).toBeUndefined();
    expect(findClientCapability("v2", "proactive.pause")?.tier).toBe("tighten");
    const { schemaVersion, schema } = CLIENT_GATEWAY_SCHEMAS.v2;
    expect(() =>
      schema.parse({
        schemaVersion,
        kind: "command",
        type: "proactive.pause",
        payload: { enabled: true },
      }),
    ).toThrow(ContractValidationError);
  });

  it("记忆没有日常动作：memory.mutate 的每种动作都要面容", () => {
    const mutate = findClientCapability("v2", "memory.mutate");
    for (const action of [
      "correct",
      "archive",
      "delete",
      "restore",
      "confirm",
      "recover",
      "pin",
      "unpin",
      "restore_version",
    ])
      expect(mutate && requiredClientTier(mutate, { action }), action).toBe("change");
  });

  it("“读”只给查询；会写状态的命令至少是“日常”", () => {
    for (const entry of CLIENT_CAPABILITY_TABLE)
      if (entry.tier === "read") expect(entry.kind, entry.type).toBe("query");
    expect(findClientCapability("v2", "memory.page.viewed")?.tier).toBe("routine");
  });

  it("生产没有装的 v1 网关整套手机上不做", () => {
    for (const entry of CLIENT_CAPABILITY_TABLE.filter((item) => item.gateway === "v1"))
      expect(entry.tier, entry.type).toBe("not_on_phone");
  });

  it("任务页的 GitHub 监控开关手机上不做", () => {
    expect(findClientCapability("v2", "github.monitor.set_state")?.tier).toBe("not_on_phone");
  });

  it("一个主对话以后：审批和建议进主对话，能力和改进这一版手机上不做", () => {
    const page = (webPage: string) => CLIENT_PAGE_TABLE.find((entry) => entry.webPage === webPage);
    for (const webPage of ["approvals", "suggestions"]) {
      const entry = page(webPage);
      expect(entry && "nativePage" in entry ? entry.nativePage : undefined, webPage).toBe("chat");
    }
    for (const webPage of ["capabilities-adapters", "improvements"]) {
      const entry = page(webPage);
      expect(entry && "notOnPhone" in entry ? entry.notOnPhone : undefined, webPage).toContain(
        "这一版手机上不做",
      );
    }
    const pages = CLIENT_PAGE_TABLE.flatMap((entry) =>
      "nativePage" in entry ? [entry.nativePage] : [],
    );
    expect(pages.filter((name) => name.startsWith("today."))).toEqual([]);
  });

  it("运维类页面留在网页：三页和它们的消息类型手机上不做，点头和服务器状态不受影响", () => {
    for (const webPage of ["workers", "health-deployment"]) {
      const page = CLIENT_PAGE_TABLE.find((entry) => entry.webPage === webPage);
      expect(page && "notOnPhone" in page ? page.notOnPhone : undefined, webPage).toContain(
        "多端分工",
      );
    }
    const operations = CLIENT_CAPABILITY_TABLE.filter(
      (entry) => entry.gateway === "v2" && entry.type.startsWith("delegation."),
    );
    expect(operations.length).toBeGreaterThanOrEqual(2);
    for (const entry of operations) {
      expect(entry.tier, entry.type).toBe("not_on_phone");
      expect(entry.reason, entry.type).toContain("多端分工");
    }
    expect(findClientCapability("v2", "approval.respond")?.tier).toBe("tighten");
    expect(findClientCapability("v2", "capability.list")?.tier).toBe("read");
  });
});
