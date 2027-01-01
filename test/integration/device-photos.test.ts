import { createHash } from "node:crypto";
import { readdir, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEVICE_ACTION_REGISTRY,
  type DeviceActionRecord,
  fixedTimeZone,
  type RuntimeProjectionImage,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import {
  TOOL_RESULT_DEVICE_ACTION_AWAITING_DEVICE,
  TOOL_RESULT_PHOTOS_FILE_NOT_KEPT,
  TOOL_RESULT_PHOTOS_LOCKED,
  TOOL_RESULT_PHOTOS_NONE,
  TOOL_RESULT_PHOTOS_NOT_SEEN,
  TOOL_RESULT_PHOTOS_SHEET,
  TOOL_RESULT_PHOTOS_SHEET_NOT_SEEN,
  TOOL_RESULT_PHOTOS_SWITCHED_OFF,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { ProductionDeviceLateReads } from "../../apps/agent-service/src/production-device-late-reads.ts";
import {
  type PerceptionToolResult,
  ProductionPerceptionTools,
} from "../../apps/agent-service/src/production-perception-tools.ts";
import type { PhotoLook } from "../../apps/agent-service/src/production-photo-look.ts";
import { runtimeEnvironmentNotice } from "../../apps/agent-service/src/production-run-policy.ts";
import {
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
} from "../fixtures/device-api-harness.ts";
import {
  addRun,
  connectDevice,
  devicePost,
  ingest,
  perceptionScope,
  recordId,
} from "../fixtures/perception-test-client.ts";

afterEach(removeDeviceHarnessDirectories);

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300, 7)]);
const ORIGINAL = Buffer.from("the untouched original of one photo");
const TICKET = {
  number: 1,
  photoId: "8A3F/L0/001",
  takenAt: "2026-12-18T21:04",
  kind: "screenshot",
  matchedWords: ["机票"],
};
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function bring(
  h: Harness,
  client: PairedClient,
  actionId: unknown,
  part: string,
  name: string,
  bytes: Buffer,
) {
  const begun = await devicePost(h, client, "actions/files/begin", {
    actionId,
    part,
    name,
    bytes: bytes.length,
    sha256: digest(bytes),
  });
  if (begun.status !== 201) return begun;
  const { uploadId } = begun.body;
  const half = Math.ceil(bytes.length / 2);
  for (const offset of [0, half])
    expect(
      (
        await devicePost(h, client, "actions/files/chunk", {
          uploadId,
          offset,
          data: bytes.subarray(offset, offset + half).toString("base64"),
        })
      ).status,
    ).toBe(200);
  return devicePost(h, client, "actions/files/complete", { uploadId });
}

function answered(done: Record<string, unknown>) {
  return { outcome: "succeeded", readBack: false, evidence: { done } };
}

async function setup(
  options: {
    seesImages?: boolean;
    keepsFiles?: boolean;
    look?: PhotoLook;
    closer?: RuntimeProjectionImage;
  } = {},
) {
  const h = await harness();
  const client = await pairAndConfirm(h);
  await devicePost(h, client, "actions/supported", { actions: ["photos.find", "photos.open"] });
  await addRun(h, "run-1");
  const saved: { name: string; bytes: Uint8Array }[] = [];
  const tools = new ProductionPerceptionTools({
    scope: perceptionScope,
    store: h.repository.perception(),
    devices: (scope) => h.repository.pairedDevices().listDevices(scope),
    readText: h.readText,
    configuration: () => h.perceptionConfiguration.current,
    ...h.actions.tools,
    acceptsImages: async () => options.seesImages ?? true,
    ...(options.look ? { lookAtPhotos: options.look } : {}),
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
        readFile: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
        saveFile: async () => Promise.reject(new Error("COMPUTER_NOT_CONFIGURED")),
        keepPicture: async (file) => {
          if (options.keepsFiles === false) throw new Error("COMPUTER_NOT_CONFIGURED");
          saved.push(file);
          return {
            card: `file in downloads/${file.name}`,
            ...(options.closer ? { image: options.closer } : {}),
          };
        },
      },
    ) as Promise<PerceptionToolResult & { value: Record<string, unknown> }>;
  const leftOver = () =>
    readdir(path.join(h.stateRoot, "data", "device-action-files")).catch(() => []);
  return { h, client, act, saved, leftOver };
}

describe("[PHOTOS] 照片留在手机里，要用时当场去找", () => {
  it("每轮的运行环境说明都提醒：答案可能在照片里时先去手机上找，再说有没有", () => {
    expect(runtimeEnvironmentNotice({ coding: false, workspaceRoot: null })).toMatch(
      /照片或截屏里时，有 photos\.find 就先去找/u,
    );
  });

  it("手机给出的小图由 Himawari 单独看一次就丢：对话、运行记录、步骤页和临时文件里都没有图，只留编号和看到了什么", async () => {
    const looks: Parameters<PhotoLook>[0][] = [];
    const { h, client, act, leftOver } = await setup({
      look: async (request) => {
        looks.push(request);
        return "1：去北京的机票截屏";
      },
    });
    const device = await connectDevice(h, client, async (delivery) => {
      expect((await bring(h, client, delivery["id"], "sheet", "sheet.jpg", JPEG)).status).toBe(201);
      return answered({ photos: [TICKET], found: 1, unread: 0 });
    });
    const found = await act("photos.find", {
      asked: "去北京那张机票",
      words: ["机票", "booking"],
      from: "2026-12-01T00:00",
    });
    expect(device.claimed[0]).toMatchObject({
      action: "photos.find",
      arguments: { words: ["机票", "booking"] },
      detail: { "zh-CN": "在这台 iPhone 的照片里找：去北京那张机票" },
    });
    expect(looks).toHaveLength(1);
    expect(looks[0]?.asked).toContain("去北京那张机票");
    expect(looks[0]?.sheet).toEqual({ mimeType: "image/jpeg", data: JPEG.toString("base64") });
    expect(found.images).toBeUndefined();
    expect(found.displayImages).toBeUndefined();
    expect(JSON.stringify(found)).not.toContain(JPEG.toString("base64").slice(0, 40));
    expect(found.value).toMatchObject({
      done: true,
      looked: "1：去北京的机票截屏",
      evidence: { done: { photos: [TICKET] } },
    });
    expect(found.value["note"]).toContain(TOOL_RESULT_PHOTOS_SHEET.text);
    expect(await h.externalContent.read(createRunId("run-1"))).toMatchObject([
      { origin: "perception_read" },
    ]);
    expect(await leftOver()).toEqual([]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 小图没看成时照实说没看，不留图，也不编看到了什么", async () => {
    for (const look of [
      async () => null,
      async () => {
        throw new Error("PICTURE_GLANCE_TIMED_OUT");
      },
    ]) {
      const { h, client, act, leftOver } = await setup({ look });
      const device = await connectDevice(h, client, async (delivery) => {
        await bring(h, client, delivery["id"], "sheet", "sheet.jpg", JPEG);
        return answered({ photos: [TICKET], found: 1, unread: 0 });
      });
      const found = await act("photos.find", { asked: "去北京那张机票" });
      expect(found.value["looked"]).toBeUndefined();
      expect(found.value["note"]).toContain(TOOL_RESULT_PHOTOS_SHEET_NOT_SEEN.text);
      expect(found.images).toBeUndefined();
      expect(found.displayImages).toBeUndefined();
      expect(await leftOver()).toEqual([]);
      await device.close();
      await h.repository.close();
    }
  });

  it("挑中的那张：看得到大图，原图一字节不差地交给电脑", async () => {
    const { h, client, act, saved, leftOver } = await setup();
    const device = await connectDevice(h, client, async (delivery) => {
      await bring(h, client, delivery["id"], "view", "view.jpg", JPEG);
      await bring(h, client, delivery["id"], "original", "IMG_0412.HEIC", ORIGINAL);
      return answered({ photo: TICKET });
    });
    const opened = await act("photos.open", { photoId: TICKET.photoId });
    expect(saved.map(({ name, bytes }) => [name, Buffer.from(bytes)])).toEqual([
      ["IMG_0412.HEIC", ORIGINAL],
    ]);
    expect(opened.value["file"]).toBe("file in downloads/IMG_0412.HEIC");
    expect(opened.images).toHaveLength(1);
    expect(await leftOver()).toEqual([]);
    await device.close();
    await h.repository.close();
  });

  it("[ADR-0443] 原图看得成时，给模型看的是从原图里取的，不再是手机缩小的那张", async () => {
    const closer = {
      mimeType: "image/jpeg",
      data: Buffer.from("from-original").toString("base64"),
    };
    const { h, client, act } = await setup({ closer });
    const device = await connectDevice(h, client, async (delivery) => {
      await bring(h, client, delivery["id"], "view", "view.jpg", JPEG);
      await bring(h, client, delivery["id"], "original", "IMG_0412.HEIC", ORIGINAL);
      return answered({ photo: TICKET });
    });
    const opened = await act("photos.open", { photoId: TICKET.photoId });
    expect(opened.images).toEqual([closer]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 模型看不了图、原图没存下时照实说，不给模型塞图，也不说有文件", async () => {
    const { h, client, act } = await setup({ seesImages: false, keepsFiles: false });
    const device = await connectDevice(h, client, async (delivery) => {
      await bring(h, client, delivery["id"], "view", "view.jpg", JPEG);
      await bring(h, client, delivery["id"], "original", "IMG_0412.HEIC", ORIGINAL);
      return answered({ photo: TICKET });
    });
    const opened = await act("photos.open", { photoId: TICKET.photoId });
    expect(opened.images).toBeUndefined();
    expect(opened.value["file"]).toBeUndefined();
    expect(opened.value["note"]).toContain(TOOL_RESULT_PHOTOS_NOT_SEEN.text);
    expect(opened.value["note"]).toContain(TOOL_RESULT_PHOTOS_FILE_NOT_KEPT.text);
    await device.close();
    await h.repository.close();
  });

  it("没找到分四种说清：找过了没有、只找了一部分、锁着够不着、开关关着", async () => {
    const { h, client, act } = await setup();
    const answers: Record<string, unknown>[] = [
      answered({ photos: [], found: 0, unread: 0 }),
      answered({ photos: [], found: 0, unread: 812 }),
      { outcome: "failed", readBack: false, reason: "PHOTOS_LOCKED" },
      { outcome: "failed", readBack: false, reason: "PHOTOS_SWITCHED_OFF" },
    ];
    const device = await connectDevice(h, client, () => answers.shift());
    const notes: unknown[] = [];
    const states: unknown[] = [];
    for (let index = 0; index < 4; index++) {
      const { value } = await act("photos.find", { asked: "一张票", words: ["没有的东西"] });
      notes.push(value["note"]);
      states.push(value["state"]);
    }
    expect(notes[0]).toContain(TOOL_RESULT_PHOTOS_NONE.text);
    expect(notes[1]).toContain("还有 812 张");
    expect(notes[1]).not.toContain(TOOL_RESULT_PHOTOS_NONE.text);
    expect(notes[2]).toBe(TOOL_RESULT_PHOTOS_LOCKED.text);
    expect(notes[3]).toBe(TOOL_RESULT_PHOTOS_SWITCHED_OFF.text);
    expect(states).toEqual(["succeeded", "succeeded", "phone_unreadable", "switched_off"]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 地名没找着、有照片没记地点、分类认不出时，不说成“都查过了，没有”", async () => {
    const { h, client, act } = await setup();
    const answers = [{ placeNotFound: true }, { withoutPlace: 3 }, { unknownScenes: ["发票"] }].map(
      (gap) => answered({ photos: [], found: 0, ...gap }),
    );
    const device = await connectDevice(h, client, () => answers.shift());
    for (let index = 0; index < 3; index++)
      expect(
        (await act("photos.find", { asked: "箱根的照片", near: "箱根" })).value["note"],
      ).not.toContain(TOOL_RESULT_PHOTOS_NONE.text);
    await device.close();
    await h.repository.close();
  });

  it("手机没取到原图时，说明原图没存下", async () => {
    const { h, client, act } = await setup();
    const device = await connectDevice(h, client, () =>
      answered({ photo: TICKET, originalMissing: true }),
    );
    expect((await act("photos.open", { photoId: TICKET.photoId })).value["note"]).toContain(
      TOOL_RESULT_PHOTOS_FILE_NOT_KEPT.text,
    );
    await device.close();
    await h.repository.close();
  });

  it("手机晚回来：先说在等手机；原图到了照样放进电脑，路径随晚到的结果送进对话，并标成外来内容", async () => {
    const { h, client, act, leftOver } = await setup();
    const device = await connectDevice(h, client);
    const waiting = await act("photos.open", { photoId: TICKET.photoId });
    expect(waiting.value).toMatchObject({
      state: "queued",
      note: TOOL_RESULT_DEVICE_ACTION_AWAITING_DEVICE.text,
    });
    const id = device.claimed[0]?.["id"];
    await bring(h, client, id, "original", "IMG_0412.HEIC", ORIGINAL);
    await devicePost(h, client, "actions/result", { id, ...answered({ photo: TICKET }) });
    const late = h.actions.lateReads[0];
    expect(late?.record.action).toBe("photos.open");
    const submitted: { summary: string; externalContent: boolean }[] = [];
    const reads = new ProductionDeviceLateReads({
      runs: { read: async () => ({ threadId: null, sourceType: "user_message" }) } as never,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      registry: DEVICE_ACTION_REGISTRY,
      bringFiles: async (record: DeviceActionRecord) =>
        (
          await h.actions.files.take({
            ownerId: perceptionScope.ownerId,
            deviceId: record.deviceId,
            actionId: record.id,
          })
        ).originals.map(({ name, bytes }) => `photos/${name} ${bytes.byteLength}`),
      onFailure: (error) => {
        throw error;
      },
    });
    reads.attach({
      inbox: {
        submit: async (event) => {
          submitted.push(event as never);
          return { accepted: true } as never;
        },
      },
      mainThread: { read: async () => undefined },
    });
    if (late) await reads.arrived(late);
    expect(submitted[0]?.summary).toContain(`photos/IMG_0412.HEIC ${ORIGINAL.length}`);
    expect(submitted[0]?.externalContent).toBe(true);
    expect(await leftOver()).toEqual([]);
    await device.close();
    await h.repository.close();
  });

  it("“找照片、看照片”只有一行开关，选“不许”后找和看都不做", async () => {
    const { h, client, act } = await setup();
    const listed = await h.actions.service.abilities();
    expect(listed.map(({ action, title }) => [action, title["zh-CN"]])).toEqual([
      ["photos.find", "找照片、看照片"],
    ]);
    const abilityId = listed[0]?.abilityId ?? "";
    expect(
      await h.actions.service.chooseAbility({
        abilityId: abilityId.replace("photos.find", "photos.open"),
        choice: "never",
      }),
    ).toBe("not_found");
    expect(await h.actions.service.chooseAbility({ abilityId, choice: "never" })).toBe("written");
    const device = await connectDevice(h, client, () => answered({}));
    for (const [action, args] of [
      ["photos.find", { asked: "一张票" }],
      ["photos.open", { photoId: TICKET.photoId }],
    ] as const)
      expect((await act(action, args)).value["done"]).toBe(false);
    expect(device.claimed).toEqual([]);
    await device.close();
    await h.repository.close();
  });

  it("[reverse] 别的设备的动作、编的编号、已经办完的动作，一张图都传不进来；小图不是图片就拒收", async () => {
    const { h, client, act } = await setup();
    const other = await pairAndConfirm(h, "Second iPhone");
    const refused: number[] = [];
    const device = await connectDevice(h, client, async (delivery) => {
      refused.push((await bring(h, other, delivery["id"], "sheet", "a.jpg", JPEG)).status);
      refused.push(
        (await bring(h, client, delivery["id"], "sheet", "a.jpg", Buffer.from("not a picture")))
          .status,
      );
      refused.push((await bring(h, client, delivery["id"], "extra", "a.jpg", JPEG)).status);
      return answered({ photos: [], found: 0, unread: 0 });
    });
    await act("photos.find", { asked: "一张票" });
    const done = device.claimed[0]?.["id"];
    refused.push((await bring(h, client, done, "sheet", "a.jpg", JPEG)).status);
    refused.push((await bring(h, client, `dact_${"0".repeat(32)}`, "sheet", "a.jpg", JPEG)).status);
    expect(refused).toEqual([404, 415, 400, 404, 404]);
    await device.close();
    await h.repository.close();
  });

  it("没人来取的图过了有效期，下次传图时清掉", async () => {
    const { h, client, act, leftOver } = await setup();
    const device = await connectDevice(h, client);
    await act("photos.find", { asked: "一张票" });
    const id = device.claimed[0]?.["id"];
    await bring(h, client, id, "sheet", "sheet.jpg", JPEG);
    const directory = path.join(h.stateRoot, "data", "device-action-files");
    const abandoned = path.join(directory, `${"a".repeat(40)}.part`);
    await writeFile(abandoned, "left behind");
    const longAgo = new Date(Date.now() - 86_400_000);
    await utimes(abandoned, longAgo, longAgo);
    await bring(h, client, id, "view", "view.jpg", JPEG);
    await expect(stat(abandoned)).rejects.toThrow("ENOENT");
    expect(await leftOver()).toHaveLength(4);
    await device.close();
    await h.repository.close();
  });

  it("照片的时间和地点不再往服务器记：旧版 App 送来的被拒收，别的记录照收", async () => {
    const { h, client } = await setup();
    const photo = await devicePost(h, client, "perception", {
      records: [
        {
          id: recordId(),
          type: "photo.asset",
          captureSource: "system_api",
          occurredAt: h.clock.now(),
          confidence: 1000,
          evidence: { assetId: "A/L0/001", latitude: 35.68, longitude: 139.76 },
        },
      ],
    });
    expect(photo.status).toBe(400);
    const kept = await ingest(h, client, [
      {
        id: recordId(),
        type: "location.visit",
        captureSource: "device_sensor",
        occurredAt: h.clock.now(),
        confidence: 1000,
        evidence: { latitude: 35.68, longitude: 139.76 },
      },
    ]);
    expect(kept.outcomes).toHaveLength(1);
    await h.repository.close();
  });
});
