import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { productionChatFiles } from "../../apps/agent-service/src/production-chat-files.ts";
import {
  agentId,
  harness,
  ownerId,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  revokeDevice,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

type H = Awaited<ReturnType<typeof harness>>;
type Client = Awaited<ReturnType<typeof pairAndConfirm>>;

const SHARE = "shareAAAAAAAAAAAAAAAAAAA";
const DAY_SECONDS = 24 * 60 * 60;

function picture(name: string, length: number): Buffer {
  const pieces: Buffer[] = [Buffer.from([0xff, 0xd8, 0xff])];
  for (let index = 0; index * 32 < length; index++)
    pieces.push(createHash("sha256").update(`${name}:${index}`).digest());
  return Buffer.concat(pieces).subarray(0, length);
}

function part(header: Record<string, unknown>, ...bytes: Buffer[]): Buffer {
  const encoded = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(encoded.length);
  return Buffer.concat([length, encoded, ...bytes]);
}

function screenshot(
  file: Buffer,
  extra: Record<string, unknown> = {},
  shown: Buffer | null = null,
): Buffer {
  return part(
    {
      shareId: SHARE,
      text: "这是什么",
      count: 1,
      index: 0,
      name: "截屏",
      fileName: "shot.png",
      picture: shown ? shown.length : "file",
      ...extra,
    },
    ...(shown ? [shown] : []),
    file,
  );
}

async function signedIn() {
  const h = await harness({
    mainThread: true,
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
  return { h, client: await pairAndConfirm(h) };
}

function sharing(
  h: H,
  client: Client,
  body: Buffer,
  extra: { readonly createdAtSeconds?: number; readonly contentType?: string } = {},
) {
  return signedRequest(h, client, {
    method: "POST",
    path: "/api/device/v1/shares",
    contentType: "application/octet-stream",
    body,
    ...extra,
  });
}

let asked = 0;

function query(h: H, client: Client, type: string, payload: Record<string, unknown>) {
  asked += 1;
  return send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/gateway",
      body: JSON.stringify({
        gateway: "thread-v3",
        type,
        messageId: `device-query-${String(asked).padStart(16, "0")}`,
        payload,
      }),
    }),
  );
}

async function ownerMessages(
  h: H,
  client: Client,
): Promise<{ messageId: string; role: string; contentRef: string }[]> {
  const located = await query(h, client, "thread.main", {});
  const { threadId } = located.json().payload.thread as { threadId: string };
  const detail = await query(h, client, "thread.detail", { threadId, afterSequence: 0, limit: 50 });
  const messages = detail.json().payload.messages as {
    messageId: string;
    role: string;
    contentRef: string;
  }[];
  return messages.filter((message) => message.role === "owner");
}

async function mainThreadTexts(h: H, client: Client): Promise<string[]> {
  const messages = await ownerMessages(h, client);
  const texts = await Promise.all(messages.map((message) => h.readText(message.contentRef)));
  return texts.map((text) => text ?? "");
}

function tags(text: string): Record<string, string>[] {
  return [...text.matchAll(/<file ([^>]*)\/>/gu)].map((tag) =>
    Object.fromEntries(
      [...(tag[1] as string).matchAll(/(\w+)="([^"]*)"/gu)].map((pair) => [pair[1], pair[2]]),
    ),
  );
}

describe("[SHARE] 分享的东西一次请求收下，服务器自己发进主对话", () => {
  it("一张截屏一次请求就成一条消息，模型看的图和原件都一字节不差", async () => {
    const { h, client } = await signedIn();
    const file = picture("shot", 600_000);
    const sent = await send(h, sharing(h, client, screenshot(file)));
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json()).toMatchObject({ state: "sent" });
    const [text, ...others] = await mainThreadTexts(h, client);
    expect(others).toEqual([]);
    expect(text).toMatch(/^这是什么\n\n<file name="截屏" /u);
    const [tag] = tags(text as string);
    expect(tag).toMatchObject({ kind: "image", bytes: String(file.length) });
    const encoded = `data:image/jpeg;base64,${file.toString("base64")}`;
    expect(await h.readText(tag?.["ref"] as string)).toBe(encoded);
    const original = await h.repository
      .payloadStore(ownerId, agentId)
      .get(tag?.["original"] as never);
    expect(original).toBeDefined();
  });

  it("[I-270103-hctg] 消息编号是手机自己就能算出来的那个，手机先显示的和主对话列出的对得上是同一条", async () => {
    const { h, client } = await signedIn();
    await send(h, sharing(h, client, screenshot(picture("same", 20_000))));
    const known = (deviceId: string) =>
      `message:${createHash("sha256").update(`${deviceId}\n${SHARE}-message`).digest("hex").slice(0, 40)}`;
    expect((await ownerMessages(h, client)).map((message) => message.messageId)).toEqual([
      known(client.deviceId),
    ]);
  });

  it("大图带一份给模型看的小图：正文里写原图大小，看的是小图", async () => {
    const { h, client } = await signedIn();
    const file = picture("large", 1_400_000);
    const shown = picture("small", 90_000);
    const sent = await send(h, sharing(h, client, screenshot(file, {}, shown)));
    expect(sent.statusCode, sent.body).toBe(200);
    const [tag] = tags((await mainThreadTexts(h, client))[0] as string);
    expect(tag).toMatchObject({ kind: "image", bytes: String(file.length) });
    expect(await h.readText(tag?.["ref"] as string)).toBe(
      `data:image/jpeg;base64,${shown.toString("base64")}`,
    );
  });

  it("几张图同时到、次序不定：收齐以前只说在等，收齐以后只发一条，图按原来的次序排", async () => {
    const { h, client } = await signedIn();
    const piece = (index: number) =>
      sharing(
        h,
        client,
        screenshot(picture(`p${index}`, 40_000 + index), {
          count: 3,
          index,
          name: `图${index}`,
          fileName: `p${index}.jpg`,
        }),
      );
    const early = await send(h, piece(2));
    expect(early.statusCode, early.body).toBe(202);
    expect(early.json()).toEqual({ state: "waiting" });
    expect(await mainThreadTexts(h, client)).toEqual([]);
    const both = await Promise.all([send(h, piece(1)), send(h, piece(0))]);
    expect(both.map((response) => response.statusCode).sort()).toEqual([200, 202]);
    const texts = await mainThreadTexts(h, client);
    expect(texts).toHaveLength(1);
    expect(tags(texts[0] as string).map((tag) => tag["name"])).toEqual(["图0", "图1", "图2"]);
  });

  it("只有文字或链接时不带文件，一次请求直接发出", async () => {
    const { h, client } = await signedIn();
    const body = part({ shareId: SHARE, text: "总结一下\nhttps://a.example/x", count: 0 });
    expect((await send(h, sharing(h, client, body))).statusCode).toBe(200);
    expect(await mainThreadTexts(h, client)).toEqual(["总结一下\nhttps://a.example/x"]);
  });

  it("系统原样重发同一个请求、主对话已经往前走了，都不报错也不多发一条", async () => {
    const { h, client } = await signedIn();
    const request = sharing(h, client, screenshot(picture("again", 50_000)));
    expect((await send(h, request)).statusCode).toBe(200);
    const next = part({ shareId: "shareBBBBBBBBBBBBBBBBBBB", text: "下一句", count: 0 });
    expect((await send(h, sharing(h, client, next))).statusCode).toBe(200);
    const again = await send(h, request);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ state: "sent" });
    const resigned = await send(h, sharing(h, client, screenshot(picture("again", 50_000))));
    expect(resigned.statusCode, resigned.body).toBe(200);
    expect(await mainThreadTexts(h, client)).toHaveLength(2);
  });

  it("断网几天后才送到也收，超过七天的不收；别的接口仍然只认五分钟内的签名", async () => {
    const { h, client } = await signedIn();
    const now = Math.floor(Date.parse(h.clock.now()) / 1000);
    const body = part({ shareId: SHARE, text: "晚到的", count: 0 });
    const old = await send(
      h,
      sharing(h, client, body, { createdAtSeconds: now - 7 * DAY_SECONDS - 1 }),
    );
    expect(old.statusCode).toBe(401);
    expect(await mainThreadTexts(h, client)).toEqual([]);
    const late = await send(
      h,
      sharing(h, client, body, { createdAtSeconds: now - 3 * DAY_SECONDS }),
    );
    expect(late.statusCode, late.body).toBe(200);
    const config = signedRequest(h, client, {
      method: "GET",
      path: "/api/device/v1/config",
      createdAtSeconds: now - DAY_SECONDS,
    });
    expect((await send(h, config)).statusCode).toBe(401);
    const fresh = signedRequest(h, client, { method: "GET", path: "/api/device/v1/config" });
    expect((await send(h, fresh)).statusCode).toBe(200);
    expect((await send(h, fresh)).statusCode).toBe(401);
  });

  it("反向：没登录、已移除的设备，和内容被改过的请求，都不收", async () => {
    const { h, client } = await signedIn();
    const body = part({ shareId: SHARE, text: "别人的", count: 0 });
    const unsigned = await h.app.inject({
      method: "POST",
      url: "/api/device/v1/shares",
      headers: { "content-type": "application/octet-stream" },
      payload: body,
    });
    expect(unsigned.statusCode).toBe(403);
    const stranger = sharing(h, { ...client, deviceId: "dev_ZZZZZZZZZZZZZZZZZZZZZZ" }, body);
    expect((await send(h, stranger)).statusCode).toBeGreaterThanOrEqual(401);
    const changed = sharing(h, client, body);
    const swapped = { ...changed, body: part({ shareId: SHARE, text: "换掉的", count: 0 }) };
    expect((await send(h, swapped)).statusCode).toBe(401);
    expect(await mainThreadTexts(h, client)).toEqual([]);
    expect((await revokeDevice(h, client, client.revision)).status).toBe(200);
    expect((await send(h, sharing(h, client, body))).statusCode).toBe(403);
  });

  it("反向：太大、太多、不是图片、格式不对的都当场拒绝，主对话里什么也没有", async () => {
    const { h, client } = await signedIn();
    const file = picture("bad", 20_000);
    const refused = async (body: Buffer, contentType?: string) =>
      (await send(h, sharing(h, client, body, contentType ? { contentType } : {}))).statusCode;
    expect(await refused(screenshot(file, { count: 1000 }))).toBe(413);
    expect(await refused(screenshot(file, { text: "字".repeat(70_000) }))).toBe(413);
    expect(await refused(screenshot(picture("huge", 1_000_000)))).toBe(413);
    expect(await refused(screenshot(Buffer.from("这不是图片")))).toBe(415);
    expect(await refused(screenshot(file), "application/json")).toBe(415);
    expect(await refused(screenshot(file, { index: 1 }))).toBe(400);
    expect(await refused(screenshot(file, { shareId: "短" }))).toBe(400);
    expect(await refused(screenshot(file, { extra: 1 }))).toBe(400);
    expect(await refused(screenshot(file, { picture: 20_000 }))).toBe(400);
    expect(await refused(screenshot(Buffer.alloc(0)))).toBe(400);
    expect(await refused(Buffer.from([0, 0, 255, 0, 1]))).toBe(400);
    expect(await refused(part({ shareId: SHARE, text: " ", count: 0 }))).toBe(400);
    const { limits } = h.configuration.current;
    h.configuration.current = {
      ...h.configuration.current,
      limits: { ...limits, "device.upload.file_bytes": 10_000 },
    };
    expect(await refused(screenshot(file))).toBe(413);
    expect(await mainThreadTexts(h, client)).toEqual([]);
  });
});
