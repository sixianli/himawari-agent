import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type DeviceLooks, LOOK_PICTURES } from "@himawari-agent/platform-node";
import { LOOK_MADE_BY_OWNER } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  LOOKS_DIRECTORY,
  loadLookShelf,
  looksLikeReader,
} from "../../apps/agent-service/src/production-looks.ts";
import {
  createThread,
  type Harness,
  harness,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";
import { connectDevice } from "../fixtures/perception-test-client.ts";

const made: string[] = [];

afterEach(async () => {
  await removeDeviceHarnessDirectories();
  await Promise.all(made.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function directoryOf(...looks: readonly (readonly [string, readonly string[]])[]) {
  const directory = await mkdtemp(path.join(tmpdir(), "looks-"));
  made.push(directory);
  for (const [place, [id, pictures]] of looks.entries()) {
    await mkdir(path.join(directory, id));
    await writeFile(
      path.join(directory, id, "look.json"),
      JSON.stringify({ name: { zh: id, en: id, ja: id }, looksLike: id, place }),
    );
    for (const picture of pictures)
      await writeFile(path.join(directory, id, `${picture}.webp`), `${id} ${picture}`);
  }
  return directory;
}

const get = (h: Harness, client: PairedClient, page: string) =>
  send(h, signedRequest(h, client, { method: "GET", path: `/api/device/v1/${page}` }));

const post = (h: Harness, client: PairedClient, page: string, body: unknown) =>
  send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: `/api/device/v1/${page}`,
      body: JSON.stringify(body),
    }),
  );

const read = async (h: Harness, client: PairedClient) =>
  (await get(h, client, "looks")).json<DeviceLooks>();

const choose = (h: Harness, client: PairedClient, body: unknown) =>
  post(h, client, "looks/choose", body);

describe("[ADR-0445] everyone picks how Himawari looks", () => {
  it("knows what it looks like now, also as something the owner made, and is the sunflower again when that is gone", async () => {
    const shelf = loadLookShelf();
    const wearing = (lookId: string | null, madeIds: readonly string[] = []) =>
      looksLikeReader({
        configuration: { ownerId: "owner", agentId: "agent" } as never,
        worn: { read: async () => ({ lookId, ownerHasSpoken: true }) },
        made: { list: async () => madeIds.map((id) => ({ id })) as never },
      })();
    expect(await wearing("cat")).toContain("橘猫");
    expect(await wearing(null)).toContain("向日葵");
    expect(await wearing("made-1", ["made-1"])).toBe(LOOK_MADE_BY_OWNER.text);
    expect(await wearing("made-1")).toBe(shelf.looksLike.get("sunflower"));
  });

  it("starts as the sunflower, keeps the choice and tells every open device once", async () => {
    const h = await harness();
    const phone = await pairAndConfirm(h);
    const mac = await pairAndConfirm(h, "Mac", "mac");
    const before = await read(h, phone);
    expect(before.current).toBe("sunflower");
    expect(before.firstMeeting).toBe(true);
    expect(before.looks[0]).toMatchObject({ id: "sunflower", pictures: null });
    const other = before.looks.find((look) => look.pictures !== null);
    if (!other) throw new Error("no other look");

    const open = await connectDevice(h, mac);
    const told = () => open.frames.filter((frame) => frame.includes("event: look.changed"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(told()).toEqual([]);
    const chosen = await choose(h, phone, { look: other.id });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json()).toMatchObject({ current: other.id, firstMeeting: false });
    for (let tries = 0; tries < 50 && told().length === 0; tries += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(told()).toEqual(["event: look.changed\ndata: {}"]);
    expect(await read(h, mac)).toMatchObject({ current: other.id, firstMeeting: false });

    await choose(h, mac, { look: "sunflower" });
    expect(await read(h, phone)).toMatchObject({ current: "sunflower", firstMeeting: false });
    await open.close();
    await h.repository.close();
  });

  it("refuses a look that is not there and leaves the current one alone", async () => {
    const h = await harness();
    const phone = await pairAndConfirm(h);
    expect((await choose(h, phone, { look: "dragon" })).statusCode).toBe(404);
    expect((await choose(h, phone, { look: "../skills" })).statusCode).toBe(400);
    expect((await choose(h, phone, {})).statusCode).toBe(400);
    expect(await read(h, phone)).toMatchObject({ current: "sunflower", firstMeeting: true });
    await h.repository.close();
  });

  it("serves each picture by what is in it and nothing else", async () => {
    const h = await harness();
    const phone = await pairAndConfirm(h);
    const { looks } = await read(h, phone);
    const drawn = looks.find((look) => look.pictures !== null);
    if (!drawn?.pictures) throw new Error("no pictures");
    const picture = (digest: string) => get(h, phone, `looks/pictures/${digest}`);
    const answer = await picture(drawn.pictures.idle);
    expect(answer.statusCode).toBe(200);
    expect(answer.headers["content-type"]).toBe("image/webp");
    expect(answer.headers["cache-control"]).toContain("immutable");
    expect(answer.rawPayload).toEqual(
      await readFile(path.join(LOOKS_DIRECTORY, drawn.id, "idle.webp")),
    );
    expect((await picture("0".repeat(64))).statusCode).toBe(404);
    await h.repository.close();
  });

  it("falls back to the sunflower when the chosen look is taken away", async () => {
    const withBear = loadLookShelf(await directoryOf(["sunflower", []], ["bear", LOOK_PICTURES]));
    const h = await harness({ looks: withBear });
    const phone = await pairAndConfirm(h);
    expect((await choose(h, phone, { look: "bear" })).json()).toMatchObject({ current: "bear" });
    (withBear.looks as unknown as unknown[]).pop();
    expect(await read(h, phone)).toMatchObject({ current: "sunflower", firstMeeting: false });
    await h.repository.close();
  });

  it("does not introduce itself to someone who has already talked to it", async () => {
    const h = await harness();
    const phone = await pairAndConfirm(h);
    await createThread(h, "thread-first-words");
    const said = await post(h, phone, "messages", {
      messageId: "device-message-looks-01",
      threadId: "thread-first-words",
      expectedRevision: 1,
      text: "你好",
    });
    expect(said.statusCode, said.body).toBe(200);
    expect(await read(h, phone)).toMatchObject({ current: "sunflower", firstMeeting: false });
    await h.repository.close();
  });
});

describe("[ADR-0445] the looks that ship", () => {
  it("has every expression of every look at one size with see-through edges", async () => {
    const sizes = new Set<string>();
    for (const look of loadLookShelf().looks.filter(({ pictures }) => pictures !== null))
      for (const picture of LOOK_PICTURES) {
        const bytes = await readFile(path.join(LOOKS_DIRECTORY, look.id, `${picture}.webp`));
        expect(bytes.toString("latin1", 12, 16), `${look.id} ${picture}`).toBe("VP8X");
        expect((bytes[20] ?? 0) & 0x10, `${look.id} ${picture} is opaque`).toBe(0x10);
        sizes.add(`${bytes.readUIntLE(24, 3) + 1}x${bytes.readUIntLE(27, 3) + 1}`);
      }
    expect([...sizes]).toEqual(["720x720"]);
  });

  it("does not start with a look that lacks an expression", async () => {
    const directory = await directoryOf(["sunflower", []], ["bear", LOOK_PICTURES.slice(1)]);
    expect(() => loadLookShelf(directory)).toThrow("LOOK_PICTURES_MISSING bear");
  });
});
