import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  type DeviceActionAuthorizationPort,
  type DeviceActionIntent,
  fixedTimeZone,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import {
  TOOL_RESULT_DEVICE_ACTION_REASON_TARGET_UNKNOWN,
  TOOL_RESULT_FILES_CHANGED_SINCE,
  TOOL_RESULT_FILES_LOCKED,
  TOOL_RESULT_FILES_NAME_TAKEN,
  TOOL_RESULT_FILES_NO_FOLDER,
  TOOL_RESULT_FILES_NONE,
  TOOL_RESULT_FILES_NOT_FETCHED,
  TOOL_RESULT_FILES_SOURCE_MISSING,
  TOOL_RESULT_FILES_SWITCHED_OFF,
  TOOL_RESULT_FILES_UNREACHABLE,
  TOOL_RESULT_FILES_VIEW_ONLY,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  type PerceptionToolResult,
  ProductionPerceptionTools,
} from "../../apps/agent-service/src/production-perception-tools.ts";
import { runtimeEnvironmentNotice } from "../../apps/agent-service/src/production-run-policy.ts";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";
import {
  addRun,
  connectDevice,
  devicePost,
  perceptionScope,
} from "../fixtures/perception-test-client.ts";

afterEach(removeDeviceHarnessDirectories);

const LEASE = Buffer.from("%PDF-1.7 the untouched lease");
const EDITED = Buffer.from("the edited lease");
const FOLDERS = [
  { folderId: "folder-icloud", name: "iCloud 云盘", canChange: false },
  { folderId: "folder-downloads", name: "下载", canChange: true },
];
const FOUND = {
  fileId: "folder-icloud:租房/租房合同.pdf",
  name: "租房合同.pdf",
  folder: "iCloud 云盘",
  folderId: "folder-icloud",
  path: "租房",
  bytes: LEASE.length,
  changedAt: "2026-03-02T10:20",
  matchedWords: ["租"],
};
const FILE_ACTIONS = [
  "files.change",
  "files.delete",
  "files.find",
  "files.open",
  "files.save",
  "files.undo",
];
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function answered(done: Record<string, unknown>, before?: Record<string, unknown>) {
  return {
    outcome: "succeeded",
    readBack: true,
    evidence: { done, ...(before ? { before } : {}) },
  };
}

const failed = (reason: string) => ({ outcome: "failed", readBack: false, reason });

async function handedOver(h: Harness, client: PairedClient, actionId: unknown) {
  return send(
    h,
    signedRequest(h, client, {
      method: "GET",
      path: `/api/device/v1/actions/files/content/${actionId}`,
    }),
  );
}

function asking() {
  const asked: DeviceActionIntent[] = [];
  const answers = new Map<string, boolean>();
  const port: DeviceActionAuthorizationPort = {
    authorize: async (intent) => {
      if (!intent.alwaysAsk && intent.actionKind !== "DELETE")
        return { decision: "allow", ownerPresent: false };
      asked.push(intent);
      return { decision: "approval", approvalId: `approval:${intent.actionId}` };
    },
    resolve: async (approvalId) => {
      const answer = answers.get(approvalId);
      if (answer === undefined) return { decision: "pending" };
      return answer
        ? { decision: "allow", ownerPresent: false }
        : { decision: "deny", reasonCode: "owner_denied" };
    },
  };
  return { port, asked, answers };
}

async function setup(computer: Record<string, Buffer> = {}, keepsFiles = true) {
  const h = await harness();
  const client = await pairAndConfirm(h);
  await devicePost(h, client, "actions/supported", { actions: FILE_ACTIONS });
  await addRun(h, "run-1");
  const approvals = asking();
  h.actions.authorization.current = approvals.port;
  const saved: { name: string; bytes: Uint8Array }[] = [];
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: h.repository.perception(),
    devices: (scope) => h.repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => h.clock.now(),
  });
  let calls = 0;
  const act = (action: string, args: Record<string, unknown> = {}) =>
    tools.run(
      {
        runId: createRunId("run-1"),
        toolCallId: `call:${++calls}`,
        capabilityRef: "device.action",
        arguments: { action, arguments: args } as never,
        dataClassification: "private",
      },
      {
        authorize: async () => undefined,
        holdInTrial: async () => undefined,
        markExternalContent: () => h.externalContent.mark(createRunId("run-1"), "perception_read"),
        keepPicture: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
        saveFile: async (file) => {
          if (!keepsFiles) throw new Error("COMPUTER_NOT_CONFIGURED");
          saved.push(file);
          return `file in downloads/${file.name}`;
        },
        readFile: async (name) => {
          const bytes = computer[name];
          if (!bytes) throw new Error("FILE_NOT_FOUND");
          return bytes;
        },
      },
    ) as Promise<PerceptionToolResult & { value: Record<string, unknown> }>;
  return { h, client, act, saved, ...approvals };
}

async function bringOriginal(h: Harness, client: PairedClient, actionId: unknown, bytes: Buffer) {
  const begun = await devicePost(h, client, "actions/files/begin", {
    actionId,
    part: "original",
    name: FOUND.name,
    bytes: bytes.length,
    sha256: digest(bytes),
  });
  const { uploadId } = begun.body;
  await devicePost(h, client, "actions/files/chunk", {
    uploadId,
    offset: 0,
    data: bytes.toString("base64"),
  });
  expect((await devicePost(h, client, "actions/files/complete", { uploadId })).status).toBe(201);
}

const foundAnswer = () => answered({ folders: FOLDERS, files: [FOUND], found: 1, unread: 0 });

describe("[FILES] 文件留在你选的文件夹里，要用时当场去找", () => {
  it("每轮的运行环境说明都提醒：答案可能在文件里时先去找，再说有没有", () => {
    expect(runtimeEnvironmentNotice({ coding: false, workspaceRoot: null })).toMatch(
      /文件里时，有 files\.find 就先去找/u,
    );
  });

  it("找到以后看原件：一字节不差地放进电脑，结果标成外来内容", async () => {
    const { h, client, act, saved } = await setup();
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") return foundAnswer();
      await bringOriginal(h, client, delivery["id"], LEASE);
      return answered({ file: FOUND, version: "1-28" });
    });
    const found = await act("files.find", { words: ["租", "lease"], types: ["pdf"] });
    expect(found.value).toMatchObject({
      done: true,
      evidence: { done: { folders: FOLDERS, files: [FOUND] } },
    });
    const opened = await act("files.open", { fileId: FOUND.fileId });
    expect(device.claimed[1]).toMatchObject({
      action: "files.open",
      detail: { "zh-CN": "取“iCloud 云盘”里的“租房合同.pdf”" },
    });
    expect(saved.map(({ name, bytes }) => [name, Buffer.from(bytes)])).toEqual([
      [FOUND.name, LEASE],
    ]);
    expect(opened.value["file"]).toBe(`file in downloads/${FOUND.name}`);
    expect(await h.externalContent.read(createRunId("run-1"))).toMatchObject([
      { origin: "perception_read" },
    ]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 没在找文件的结果里出现过的编号，一律不看、不改、不删，手机收不到", async () => {
    const { h, client, act } = await setup({ "out/a.pdf": EDITED });
    const device = await connectDevice(h, client, foundAnswer);
    await act("files.find", {});
    const guessed = "folder-icloud:工资/密码.txt";
    for (const [action, args] of [
      ["files.open", { fileId: guessed }],
      ["files.change", { fileId: guessed, version: "1-1", file: "out/a.pdf" }],
      ["files.delete", { fileId: guessed }],
      ["files.save", { folderId: "folder-secret", name: "a.pdf", file: "out/a.pdf" }],
    ] as const)
      await expect(act(action, args)).rejects.toMatchObject({
        note: TOOL_RESULT_DEVICE_ACTION_REASON_TARGET_UNKNOWN.text,
      });
    expect(device.claimed).toHaveLength(1);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 原件没放进电脑时照实说没取到，不说已经看过", async () => {
    const { h, client, act } = await setup({}, false);
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") return foundAnswer();
      await bringOriginal(h, client, delivery["id"], LEASE);
      return answered({ file: FOUND, version: "1-28" });
    });
    await act("files.find", {});
    const opened = await act("files.open", { fileId: FOUND.fileId });
    expect(opened.value["file"]).toBeUndefined();
    expect(opened.value["note"]).toContain(TOOL_RESULT_FILES_NOT_FETCHED.text);
    await device.close();
    await h.repository.close();
  });

  it("没找到分开说清：找过了没有、只找了一部分、锁着、打不开、没选过文件夹、开关关着", async () => {
    const { h, client, act } = await setup();
    const nothing = { folders: FOLDERS, files: [], found: 0 };
    const answers: Record<string, unknown>[] = [
      answered({ ...nothing, unread: 0 }),
      answered({ ...nothing, unread: 12, notDownloaded: 340, noText: 5 }),
      answered({
        ...nothing,
        folders: [
          { ...FOLDERS[0], unreachable: true },
          { ...FOLDERS[1], unfinished: true },
        ],
      }),
      failed("FILES_LOCKED"),
      failed("FILES_UNREACHABLE"),
      failed("FILES_NO_FOLDER"),
      failed("FILES_SWITCHED_OFF"),
    ];
    const device = await connectDevice(h, client, () => answers.shift());
    const notes: unknown[] = [];
    const states: unknown[] = [];
    for (let index = 0; index < 7; index++) {
      const { value } = await act("files.find", { words: ["没有的东西"] });
      notes.push(value["note"]);
      states.push(value["state"]);
    }
    expect(notes[0]).toContain(TOOL_RESULT_FILES_NONE.text);
    expect(notes[1]).toContain("还没读过里面的字的有 12 份，还没下载到这台设备的有 340 份");
    expect(notes[1]).not.toContain(TOOL_RESULT_FILES_NONE.text);
    expect(notes[2]).toContain("打不开或没看完的文件夹有 2 个");
    expect(notes[2]).not.toContain(TOOL_RESULT_FILES_NONE.text);
    expect(notes.slice(3)).toEqual([
      TOOL_RESULT_FILES_LOCKED.text,
      TOOL_RESULT_FILES_UNREACHABLE.text,
      TOOL_RESULT_FILES_NO_FOLDER.text,
      TOOL_RESULT_FILES_SWITCHED_OFF.text,
    ]);
    expect(states).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
      "phone_unreadable",
      "phone_unreadable",
      "failed",
      "switched_off",
    ]);
    await device.close();
    await h.repository.close();
  });

  it("能改的文件夹：存新文件和改原来的都不问，手机拿到的就是电脑里那份；改完能撤回", async () => {
    const { h, client, act, asked } = await setup({ "out/lease.pdf": EDITED });
    const received: { action: unknown; bytes: Buffer; sha256: unknown }[] = [];
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") return foundAnswer();
      if (delivery["action"] === "files.undo") return answered({ undone: true });
      const response = await handedOver(h, client, delivery["id"]);
      expect(response.statusCode).toBe(200);
      received.push({
        action: delivery["action"],
        bytes: response.rawPayload,
        sha256: (delivery["arguments"] as Record<string, unknown>)["file"],
      });
      return answered({ fileId: FOUND.fileId }, { changeId: delivery["id"], name: FOUND.name });
    });
    await act("files.find", {});
    const saving = await act("files.save", {
      folderId: "folder-downloads",
      path: "租房",
      name: "租房合同-改.pdf",
      file: "out/lease.pdf",
    });
    const changing = await act("files.change", {
      fileId: FOUND.fileId,
      version: "1-28",
      file: "out/lease.pdf",
    });
    expect([saving.value["done"], changing.value["done"]]).toEqual([true, true]);
    expect(asked).toEqual([]);
    expect(received).toEqual(
      ["files.save", "files.change"].map((action) => ({
        action,
        bytes: EDITED,
        sha256: digest(EDITED),
      })),
    );
    expect(device.claimed.slice(1).map((delivery) => delivery["detail"])).toMatchObject([
      { "zh-CN": "把“租房合同-改.pdf”存进“下载/租房”" },
      { "zh-CN": "改“iCloud 云盘”里的“租房合同.pdf”，原来的先留一份" },
    ]);
    const [changed] = await h.actions.service
      .views({
        deviceId: null,
        states: ["succeeded"],
        limit: 10,
      })
      .then((views) => views.filter(({ action }) => action === "files.change"));
    expect(changed?.undo).toBe("available");
    const [phone] = await h.repository.pairedDevices().listDevices(perceptionScope);
    if (!phone || !changed) throw new Error("fixture lost the change");
    await h.actions.service.undo({ device: phone, actionId: changed.id, ownerPresent: true });
    expect(device.claimed.at(-1)).toMatchObject({
      action: "files.undo",
      arguments: { changeId: changed.id, name: FOUND.name, kind: "changed" },
      detail: { "zh-CN": "把“租房合同.pdf”换回原来的" },
    });
    await device.close();
    await h.repository.close();
  });

  it("删文件、盖掉同名的、把只能看的改成能看能改，每次都先问；同意后手机才收到，拿到的是出卡那一刻的内容", async () => {
    const computer = { "out/lease.pdf": EDITED };
    const { h, client, act, asked, answers } = await setup(computer);
    const got: Buffer[] = [];
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") return foundAnswer();
      if (delivery["action"] === "files.save")
        got.push((await handedOver(h, client, delivery["id"])).rawPayload);
      return answered({}, { changeId: delivery["id"], name: FOUND.name });
    });
    await act("files.find", {});
    const save = { folderId: "folder-icloud", name: FOUND.name, file: "out/lease.pdf" };
    const states = [
      (await act("files.delete", { fileId: FOUND.fileId })).value["state"],
      (await act("files.save", { ...save, replace: true })).value["state"],
      (await act("files.save", { ...save, allowChange: true })).value["state"],
    ];
    computer["out/lease.pdf"] = Buffer.from("changed after the card went out");
    expect(states).toEqual(["waiting_owner", "waiting_owner", "waiting_owner"]);
    expect(device.claimed).toHaveLength(1);
    expect(asked.map(({ detail }) => detail["zh-CN"])).toEqual([
      "删掉“iCloud 云盘”里的“租房合同.pdf”",
      "用新的盖掉“iCloud 云盘”里的“租房合同.pdf”，原来的先留一份",
      "“iCloud 云盘”现在“只能看”。要让我把“租房合同.pdf”存进去吗？",
    ]);
    const waiting = await h.actions.service.views({
      deviceId: null,
      states: ["waiting_owner"],
      limit: 10,
    });
    expect(waiting.map(({ confirmLabel }) => confirmLabel["zh-CN"]).sort()).toEqual(
      ["删掉", "改成“能看能改”，存进去", "盖掉"].sort(),
    );
    const allowed = asked[2]?.actionId;
    answers.set(`approval:${allowed}`, true);
    answers.set(`approval:${asked[0]?.actionId}`, false);
    await h.actions.service.reconcile();
    await expect.poll(() => device.claimed.length).toBe(2);
    expect(device.claimed[1]).toMatchObject({
      id: allowed,
      action: "files.save",
      arguments: { allowChange: true },
    });
    await expect.poll(() => got.length).toBe(1);
    expect(got[0]).toEqual(EDITED);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 只能看、同名、看过后又变了、电脑里没这份文件时，说清没动和下一步怎么办", async () => {
    const { h, client, act } = await setup({ "out/lease.pdf": EDITED });
    const answers = [
      foundAnswer(),
      failed("FILES_VIEW_ONLY"),
      failed("FILES_NAME_TAKEN"),
      failed("FILES_CHANGED_SINCE"),
    ];
    const device = await connectDevice(h, client, () => answers.shift());
    await act("files.find", {});
    const save = { folderId: "folder-icloud", name: "a.pdf", file: "out/lease.pdf" };
    const change = { fileId: FOUND.fileId, version: "1-28", file: "out/lease.pdf" };
    expect((await act("files.save", save)).value["note"]).toBe(TOOL_RESULT_FILES_VIEW_ONLY.text);
    expect((await act("files.save", save)).value["note"]).toBe(TOOL_RESULT_FILES_NAME_TAKEN.text);
    expect((await act("files.change", change)).value["note"]).toBe(
      TOOL_RESULT_FILES_CHANGED_SINCE.text,
    );
    await expect(act("files.save", { ...save, file: "out/none.pdf" })).rejects.toMatchObject({
      note: TOOL_RESULT_FILES_SOURCE_MISSING.text,
    });
    expect(device.claimed).toHaveLength(4);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 别的设备、编的编号、不带文件的动作、已经办完的动作，都取不到电脑里的文件", async () => {
    const { h, client, act } = await setup({ "out/lease.pdf": EDITED });
    const other = await pairAndConfirm(h, "Second iPhone");
    const statuses: number[] = [];
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") {
        statuses.push((await handedOver(h, client, delivery["id"])).statusCode);
        return foundAnswer();
      }
      statuses.push((await handedOver(h, other, delivery["id"])).statusCode);
      statuses.push((await handedOver(h, client, `dact_${"0".repeat(32)}`)).statusCode);
      return answered({}, { changeId: delivery["id"], name: "a.pdf" });
    });
    await act("files.find", {});
    await act("files.save", { folderId: "folder-downloads", name: "a.pdf", file: "out/lease.pdf" });
    statuses.push((await handedOver(h, client, device.claimed[1]?.["id"])).statusCode);
    expect(statuses).toEqual([404, 404, 404, 404]);
    await device.close();
    await h.repository.close();
  });

  it("电脑里的文件在服务器上只留一份临时的；临时的没了，手机拿不到，不会拿到别的", async () => {
    const { h, client, act } = await setup({ "out/lease.pdf": EDITED });
    const directory = path.join(h.stateRoot, "data", "device-action-files");
    const statuses: number[] = [];
    const device = await connectDevice(h, client, async (delivery) => {
      if (delivery["action"] === "files.find") return foundAnswer();
      const names = await readdir(directory);
      expect(names).toHaveLength(1);
      const [name] = names;
      expect(await readFile(path.join(directory, name ?? ""))).toEqual(EDITED);
      await rm(path.join(directory, name ?? ""));
      statuses.push((await handedOver(h, client, delivery["id"])).statusCode);
      return failed("FILES_NOT_FETCHED");
    });
    await act("files.find", {});
    await act("files.save", { folderId: "folder-downloads", name: "a.pdf", file: "out/lease.pdf" });
    expect(statuses).toEqual([404]);
    await device.close();
    await h.repository.close();
  });

  it("“找文件、看文件”只有一行开关：选“不许”后找、看、存、改、删都不做；撤回用的动作不给模型看", async () => {
    const { h, act } = await setup({ "out/lease.pdf": EDITED });
    const listed = await h.actions.service.abilities();
    expect(listed.map(({ action, title }) => [action, title["zh-CN"]])).toEqual([
      ["files.find", "找文件、看文件"],
    ]);
    const described = await act("describe");
    expect(JSON.stringify(described.value)).toContain("files.save");
    expect(JSON.stringify(described.value)).not.toContain("files.undo");
    const abilityId = listed[0]?.abilityId ?? "";
    expect(await h.actions.service.chooseAbility({ abilityId, choice: "never" })).toBe("written");
    expect(JSON.stringify((await act("describe")).value)).not.toContain("files.");
    await h.repository.close();
  });
});
