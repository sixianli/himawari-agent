import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { productionChatFiles } from "../../apps/agent-service/src/production-chat-files.ts";
import {
  agentId,
  createThread,
  harness,
  ownerId,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

type H = Awaited<ReturnType<typeof harness>>;
type Client = Awaited<ReturnType<typeof pairAndConfirm>>;

const REQUEST = "BBBBBBBBBBBBBBBBBBBBBB";
const THREAD = "thread:device-files";

function memoryExport(): Buffer {
  const lines: string[] = ["# 记忆导出"];
  for (let day = 1; lines.join("\n").length < 900_000; day++)
    lines.push(`## 第 ${day} 天`, `今天的记录 ${day}：`.padEnd(400, "向"));
  lines.push("最后一行：结束");
  return Buffer.from(`${lines.join("\n")}\n`);
}

function photoOriginal(length: number): Buffer {
  const pieces: Buffer[] = [];
  for (let index = 0; index * 32 < length; index++)
    pieces.push(createHash("sha256").update(`photo:${index}`).digest());
  return Buffer.concat(pieces).subarray(0, length);
}

function encodedByTheApp(body: Record<string, unknown>): string {
  return JSON.stringify(body).replaceAll("/", "\\/");
}

async function withFiles() {
  const h = await harness({
    chatAttachments: { images: true },
    chatFiles: ({ repository, protector, admission, stateRoot, now }) =>
      productionChatFiles({
        stateRoot,
        ownerId,
        agentId,
        threads: repository.threadRepository(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector,
        admission,
        grant: async () => null,
        contextWindow: 1_000_000,
        now,
      }),
  });
  const client = await pairAndConfirm(h);
  await createThread(h, THREAD);
  return { h, client };
}

function post(h: H, client: Client, route: string, body: Record<string, unknown>) {
  return send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: `/api/device/v1/files/${route}`,
      body: JSON.stringify(body),
    }),
  );
}

function begin(h: H, client: Client, file: Buffer, extra: Record<string, unknown> = {}) {
  return post(h, client, "begin", {
    requestId: REQUEST,
    threadId: THREAD,
    name: "andy-memory-export.md",
    bytes: file.length,
    sha256: createHash("sha256").update(file).digest("hex"),
    ...extra,
  });
}

describe("[ATTACH] 文件原样分块上传、能续传", () => {
  it("上限从配置读：/config 给出单个文件上限和每块大小，超过上限的在开始时就拒绝并说上限多少", async () => {
    const { h, client } = await withFiles();
    const limits = h.configuration.current.limits;
    const config = await send(
      h,
      signedRequest(h, client, { method: "GET", path: "/api/device/v1/config" }),
    );
    const attachments = config.json()["attachments"] as Record<string, number>;
    expect(attachments["fileBytes"]).toBe(limits["device.upload.file_bytes"]);
    expect(attachments["chunkBytes"]).toBe(
      Math.floor((limits["device.request.body_bytes"] - 512) / 4) * 3,
    );
    const tooLarge = await post(h, client, "begin", {
      requestId: REQUEST,
      threadId: THREAD,
      name: "huge.bin",
      bytes: limits["device.upload.file_bytes"] + 1,
      sha256: "0".repeat(64),
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.json()).toMatchObject({
      error: { code: "DEVICE_UPLOAD_TOO_LARGE", limit: limits["device.upload.file_bytes"] },
    });
    const noThread = await begin(h, client, Buffer.from("x"), { threadId: "thread-missing" });
    expect(noThread.statusCode).toBe(404);
    await h.repository.close();
  });

  it("一个大文件分几块传，中途断了重新开始会告诉已收到多少、从那里接着传；传完原件完整保存，消息里放的是文件卡而不是全文", async () => {
    const { h, client } = await withFiles();
    const file = memoryExport();
    const started = await begin(h, client, file);
    expect(started.statusCode, started.body).toBe(201);
    const { uploadId, received, chunkBytes } = started.json() as {
      uploadId: string;
      received: number;
      chunkBytes: number;
    };
    expect(received).toBe(0);
    expect(file.length).toBeGreaterThan(chunkBytes);
    const chunk = (offset: number) =>
      post(h, client, "chunk", {
        uploadId,
        offset,
        data: file.subarray(offset, offset + chunkBytes).toString("base64"),
      });
    expect((await chunk(0)).json()).toEqual({ received: Math.min(chunkBytes, file.length) });

    const early = await post(h, client, "complete", { uploadId });
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ error: { code: "DEVICE_FILE_UPLOAD_INCOMPLETE" } });
    const resumed = await begin(h, client, file);
    expect(resumed.json()).toMatchObject({ uploadId, received: chunkBytes });
    const wrongOffset = await chunk(0);
    expect(wrongOffset.statusCode).toBe(409);
    expect(wrongOffset.json()).toMatchObject({
      error: { code: "DEVICE_FILE_UPLOAD_OFFSET", received: chunkBytes },
    });

    for (let offset = chunkBytes; offset < file.length; offset += chunkBytes)
      expect((await chunk(offset)).statusCode).toBe(200);
    const done = await post(h, client, "complete", { uploadId });
    expect(done.statusCode, done.body).toBe(201);
    const result = done.json() as Record<string, unknown>;
    expect(result).toMatchObject({
      name: "andy-memory-export.md",
      bytes: file.length,
      placed: false,
    });
    expect(await h.readText(result["original"] as string)).toBe(file.toString("utf8"));
    const card = await h.readText(result["ref"] as string);
    expect(card).toContain("你的电脑现在没准备好");
    expect(card).not.toContain("最后一行：结束");
    const payload = await h.repository.payloadStore(ownerId, agentId).get(result["ref"] as never);
    expect(payload?.contentType).toBe("text/x-himawari-attachment");

    const again = await post(h, client, "complete", { uploadId });
    expect(again.json()).toEqual(result);
    expect(await readdir(path.join(h.stateRoot, "data", "chat-uploads"))).toEqual([
      `${uploadId}.json`,
    ]);
    await h.repository.close();
  });

  it.each([
    ["照片原图", photoOriginal],
    ["编码后全是斜杠的内容", (length: number) => Buffer.alloc(length, 0xff)],
  ])(
    "手机把 / 写成 \\/ 时，正好装满一块的%s也收下（事故 I-261222-lc2c）",
    async (_name, content) => {
      const { h, client } = await withFiles();
      const { chunkBytes } = (await begin(h, client, Buffer.from("x"))).json() as {
        chunkBytes: number;
      };
      const file = content(chunkBytes + 1000);
      const started = await begin(h, client, file, { requestId: "CCCCCCCCCCCCCCCCCCCCCC" });
      const { uploadId } = started.json() as { uploadId: string };
      for (let offset = 0; offset < file.length; offset += chunkBytes) {
        const body = encodedByTheApp({
          uploadId,
          offset,
          data: file.subarray(offset, offset + chunkBytes).toString("base64"),
        });
        if (offset === 0)
          expect(body.length).toBeGreaterThan(
            h.configuration.current.limits["device.request.body_bytes"],
          );
        const sent = await send(
          h,
          signedRequest(h, client, {
            method: "POST",
            path: "/api/device/v1/files/chunk",
            body,
          }),
        );
        expect(sent.statusCode, sent.body).toBe(200);
      }
      const done = await post(h, client, "complete", { uploadId });
      expect(done.statusCode, done.body).toBe(201);
      expect(done.json()).toMatchObject({ bytes: file.length });
      await h.repository.close();
    },
  );

  it("反向：一块里的内容超过说好的大小，照样拒收", async () => {
    const { h, client } = await withFiles();
    const file = photoOriginal(1_000_000);
    const { uploadId, chunkBytes } = (await begin(h, client, file)).json() as {
      uploadId: string;
      chunkBytes: number;
    };
    const sent = await post(h, client, "chunk", {
      uploadId,
      offset: 0,
      data: file.subarray(0, chunkBytes + 3).toString("base64"),
    });
    expect(sent.statusCode).toBe(413);
    await h.repository.close();
  });

  it("反向：内容和开始时说的指纹对不上，不收下，要从头再传", async () => {
    const { h, client } = await withFiles();
    const file = Buffer.from("合同第一页\n");
    const { uploadId } = (await begin(h, client, file)).json() as { uploadId: string };
    await post(h, client, "chunk", {
      uploadId,
      offset: 0,
      data: Buffer.from("合同第二页\n").toString("base64"),
    });
    const done = await post(h, client, "complete", { uploadId });
    expect(done.statusCode).toBe(422);
    expect(done.json()).toMatchObject({
      error: { code: "DEVICE_UPLOAD_DIGEST_MISMATCH", received: 0 },
    });
    expect((await begin(h, client, file)).json()).toMatchObject({ received: 0 });
    await h.repository.close();
  });

  it("照片也分块传：断了从收到的地方接着传，传完存成模型能看的图片，内容一字节不差", async () => {
    const { h, client } = await withFiles();
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), photoOriginal(700_000)]);
    const asImage = { name: "photo.jpg", as: "image" };
    const { uploadId } = (await begin(h, client, photo, asImage)).json() as { uploadId: string };
    const piece = (offset: number, length: number) =>
      post(h, client, "chunk", {
        uploadId,
        offset,
        data: photo.subarray(offset, offset + length).toString("base64"),
      });
    expect((await piece(0, 200_000)).json()).toEqual({ received: 200_000 });
    expect((await begin(h, client, photo, asImage)).json()).toMatchObject({
      uploadId,
      received: 200_000,
    });
    expect((await piece(200_000, photo.length)).statusCode).toBe(200);
    const done = await post(h, client, "complete", { uploadId });
    expect(done.statusCode, done.body).toBe(201);
    const result = done.json() as Record<string, unknown>;
    expect(result).toMatchObject({ kind: "image", original: null, bytes: photo.length });
    const payload = await h.repository.payloadStore(ownerId, agentId).get(result["ref"] as never);
    expect(payload?.contentType).toBe("text/x-himawari-image");
    expect(await h.readText(result["ref"] as string)).toBe(
      `data:image/jpeg;base64,${photo.toString("base64")}`,
    );
    expect((await post(h, client, "complete", { uploadId })).json()).toEqual(result);
    await h.repository.close();
  });

  it("反向：不是图片的内容、超过图片上限的、写错用途的，都不当照片收下", async () => {
    const { h, client } = await withFiles();
    const text = Buffer.from("这不是照片\n");
    const { uploadId } = (await begin(h, client, text, { as: "image" })).json() as {
      uploadId: string;
    };
    await post(h, client, "chunk", { uploadId, offset: 0, data: text.toString("base64") });
    const done = await post(h, client, "complete", { uploadId });
    expect(done.statusCode).toBe(415);
    expect(done.json()).toMatchObject({ error: { code: "DEVICE_FILE_IMAGE_UNREADABLE" } });
    const config = await send(
      h,
      signedRequest(h, client, { method: "GET", path: "/api/device/v1/config" }),
    );
    const { imageCharacters } = config.json()["attachments"] as { imageCharacters: number };
    const large = await begin(h, client, text, { as: "image", bytes: imageCharacters });
    expect(large.statusCode).toBe(413);
    expect((await begin(h, client, text, { as: "video" })).statusCode).toBe(400);
    await h.repository.close();
  });

  it("没有这个功能的服务器不提供上传接口", async () => {
    const h = await harness({ chatAttachments: { images: true } });
    const client = await pairAndConfirm(h);
    expect((await begin(h, client, Buffer.from("x"))).statusCode).toBe(404);
    await h.repository.close();
  });
});
