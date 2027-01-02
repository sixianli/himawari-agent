import {
  type ClockPort,
  fixedTimeZone,
  type RuntimeToolInvocation,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.ts";
import { productionDeviceAccessAsks } from "../../apps/agent-service/src/production-device-access-asks.ts";
import { productionDeviceActionAuthorization } from "../../apps/agent-service/src/production-device-action-authorization.ts";
import { ProductionDeviceLateReads } from "../../apps/agent-service/src/production-device-late-reads.ts";
import type { InboxSourceRegistry } from "../../apps/agent-service/src/production-inbox.ts";
import { ProductionPerceptionTools } from "../../apps/agent-service/src/production-perception-tools.ts";
import { agentId, type Harness, ownerId } from "../fixtures/device-api-harness.ts";
import { ACCESS_ADD_REQUEST, ACCESS_FOLDER_REQUEST, ACCESS_READ_REQUEST } from "./answers.ts";

const ACTIONS = {
  added: "calendar.create",
  found: "files.find",
  read: "calendar.read",
} as const;
const SAID = {
  [ACTIONS.added]: { done: "日历里加好了。", not: "日历里没有加上，因为没有允许。" },
  [ACTIONS.found]: { done: "文件夹里找过了。", not: "文件夹没有选，没有找。" },
  [ACTIONS.read]: { done: "日历看过了：", not: "日历没有看成，因为没有允许。" },
} as const;
const WAITS = "要先在下面点一下。";
const NO_ACTIVITY = { activityIcon: "calendar" };

type Said = keyof typeof SAID;

export interface DeviceAccess {
  readonly run: (invocation: RuntimeToolInvocation) => Promise<string>;
  readonly attach: (
    sources: InboxSourceRegistry,
    target: Parameters<ProductionDeviceLateReads["attach"]>[0],
  ) => void;
}

export function deviceAccess(input: {
  readonly h: Harness;
  readonly ownerScope: OwnerScopeAuthorization;
  readonly registry: ToolActionRegistry;
  readonly clock: ClockPort;
}): DeviceAccess {
  const { h, ownerScope, registry, clock } = input;
  const scope = { ownerId, agentId };
  const lateReads = new ProductionDeviceLateReads({
    runs: h.repository.runExecutionSource(ownerId, agentId),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    onFailure: (error) => {
      process.stderr.write(`IOS_E2E_LATE_READ_FAILED ${String(error)}\n`);
    },
  });
  h.actions.authorization.current = productionDeviceActionAuthorization({ ownerScope, registry });
  h.actions.access.current = productionDeviceAccessAsks({
    ownerScope,
    registry,
    locale: async () => "zh-CN",
    deviceName: async (deviceId) =>
      (await h.repository.pairedDevices().listDevices(scope)).find(({ id }) => id === deviceId)
        ?.name ?? deviceId,
    wanted: (runId) => lateReads.wantedByOwner(runId),
  });
  h.actions.lateReadsGoTo.current = lateReads;
  const tools = new ProductionPerceptionTools({
    scope,
    store: h.repository.perception(),
    devices: (owned) => h.repository.pairedDevices().listDevices(owned),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => clock.now(),
  });
  return {
    attach: (sources, target) => {
      lateReads.registerSources(sources);
      lateReads.attach(target);
    },
    run: async (invocation) =>
      JSON.stringify(
        (
          await tools.run(invocation, {
            authorize: async () => undefined,
            holdInTrial: async () => undefined,
            readFile: async () => new Uint8Array(),
            saveFile: async () => "",
            keepPicture: async () => ({ card: "" }),
            markExternalContent: async () => undefined,
          })
        ).value,
      ),
  };
}

const wallClock = (from: number) => new Date(from + 9 * 3_600_000).toISOString().slice(0, 16);

export function accessCall(
  owner: string,
): { name: string; input: Record<string, unknown> } | undefined {
  const now = Date.now();
  const hour = 3_600_000;
  const call = (action: Said, args: Record<string, unknown>) => ({
    name: "device_action",
    input: { action, arguments: args, ...NO_ACTIVITY, activity: "在看你的设备" },
  });
  if (owner.includes(ACCESS_ADD_REQUEST))
    return call(ACTIONS.added, {
      title: owner.slice(0, 60),
      start: wallClock(now + hour),
      end: wallClock(now + 2 * hour),
    });
  if (owner.includes(ACCESS_READ_REQUEST))
    return call(ACTIONS.read, { from: wallClock(now - hour), to: wallClock(now + 24 * hour) });
  if (owner.includes(ACCESS_FOLDER_REQUEST)) return call(ACTIONS.found, { words: ["合同"] });
  return undefined;
}

function said(action: Said, result: string): string {
  const { state, evidence } = JSON.parse(result) as {
    state?: string;
    evidence?: { done?: { events?: readonly { title?: string }[] } };
  };
  if (state === "waiting_access") return WAITS;
  if (state === "queued") return "还在等你的设备。";
  if (state !== "succeeded") return SAID[action].not;
  const titles = evidence?.done?.events?.map(({ title }) => title).join("、");
  return `${SAID[action].done}${action === ACTIONS.read ? `${titles || "什么也没有"}。` : ""}`;
}

export function accessSaid(owner: string, result: string): string | undefined {
  const action = accessCall(owner)?.input["action"] as Said | undefined;
  return action && said(action, result);
}

export function lateAccessSaid(event: string): string | undefined {
  const late = / 用 device_action 发起的 (\S+) 现在有结果了：\n(\{.*\})/u.exec(event);
  return late?.[1] && late[2] && late[1] in SAID ? said(late[1] as Said, late[2]) : undefined;
}

export const ACCESS_ANSWERS = Object.freeze({
  accessAddRequest: ACCESS_ADD_REQUEST,
  accessReadRequest: ACCESS_READ_REQUEST,
  accessFolderRequest: ACCESS_FOLDER_REQUEST,
  accessWaits: WAITS,
  accessAdded: SAID[ACTIONS.added].done,
  accessNotAdded: SAID[ACTIONS.added].not,
  accessRead: SAID[ACTIONS.read].done,
  accessNotRead: SAID[ACTIONS.read].not,
  accessLooked: SAID[ACTIONS.found].done,
});
