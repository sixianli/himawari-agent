import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type DeviceFreshLook,
  type DeviceLooks,
  ImagesApiPictureMaker,
  LOOK_PICTURES,
} from "@himawari-agent/platform-node";
import { LOOK_MOODS } from "@himawari-agent/prompt-catalog";
import { ManualClock } from "@himawari-agent/testing";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { MadeLooks } from "../../apps/agent-service/src/made-looks.ts";
import {
  agentId,
  type Harness,
  harness,
  ownerId,
  type PairedClient,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";
import { type JudgmentService, startJudgmentService } from "../fixtures/judgment-service.ts";

const fox = (kind: string) =>
  readFileSync(
    new URL(`../../packages/platform-node/test/fixtures/looks/fox-${kind}.webp`, import.meta.url),
  );
const CALM = fox("idle");
const HOLDING = fox("hold");
const PRICE = 10_000;
const ALIVE = "Bring this exact object to life";

const refused = {
  status: 400,
  body: JSON.stringify({ error: { code: "content_policy_violation" } }),
};
const drawn = (bytes: Uint8Array) => ({
  status: 200,
  body: JSON.stringify({ data: [{ b64_json: Buffer.from(bytes).toString("base64") }] }),
});
type Answer = ReturnType<typeof drawn>;

const servers: Server[] = [];
const judges: JudgmentService[] = [];

afterEach(async () => {
  await removeDeviceHarnessDirectories();
  await Promise.all(judges.splice(0).map((judge) => judge.close()));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const photo = () =>
  sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><circle cx="300" cy="300" r="200" fill="#c9531f"/></svg>',
    ),
  )
    .png()
    .toBuffer();

async function studio({
  draw = (prompt) => drawn(prompt.startsWith(ALIVE) ? CALM : HOLDING),
  judged = () => "allowed",
  mostUsdCentsAMonth = 300,
}: {
  readonly draw?: (prompt: string, asked: number) => Answer;
  readonly judged?: (asked: number) => string | null;
  readonly mostUsdCentsAMonth?: number;
} = {}) {
  const prompts: string[] = [];
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", async () => {
      const form = await new Response(Buffer.concat(parts), {
        headers: { "content-type": request.headers["content-type"] ?? "" },
      }).formData();
      const prompt = String(form.get("prompt"));
      prompts.push(prompt);
      const { status, body } = draw(prompt, prompts.filter((one) => one === prompt).length);
      response.writeHead(status).end(body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let looked = 0;
  const judge = await startJudgmentService({
    kinds: ["lookAllowed"],
    answer: () => {
      looked += 1;
      const choice = judged(looked);
      return choice && { choice, confidence: 97 };
    },
  });
  judges.push(judge);
  const drawing = {
    company: "Meta",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    secretRef: "picture-maker",
    model: "muse-image-2.0",
    size: "1024x1024",
    timeoutMs: 5_000,
    usdMicrosPerPicture: PRICE,
    mostUsdCentsAMonth,
  };
  const clock = new ManualClock("2026-11-12T00:00:00.000Z");
  const failures: { readonly step: string; readonly code: string }[] = [];
  let made: MadeLooks | undefined;
  const h = await harness({
    clock,
    madeLooks: ({ repository, protector, onPictures }) => {
      made = new MadeLooks({
        configuration: { ownerId, agentId },
        maker: new ImagesApiPictureMaker({ configuration: drawing, key: async () => "key" }),
        drawing,
        judge: judge.judge,
        store: repository.madeLooks(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector,
        clock,
        onPictures,
        onFailure: (failure) => failures.push(failure),
      });
      return made;
    },
  });
  const phone = await pairAndConfirm(h);
  return {
    h,
    phone,
    clock,
    prompts,
    failures,
    settled: async () => made?.settled(),
    stored: () => h.repository.madeLooks().list({ ownerId, agentId }),
    spent: () => h.repository.madeLooks().drawnSince({ ownerId, agentId, since: "2026" }),
  };
}

const get = (h: Harness, client: PairedClient, page: string) =>
  send(h, signedRequest(h, client, { method: "GET", path: `/api/device/v1/${page}` }));
const looks = async (h: Harness, client: PairedClient) =>
  (await get(h, client, "looks")).json<DeviceLooks>();
const post = (h: Harness, client: PairedClient, page: string, body: unknown) =>
  send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: `/api/device/v1/${page}`,
      body: JSON.stringify(body),
    }),
  );
const make = async (h: Harness, client: PairedClient, bytes?: Uint8Array) =>
  send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/looks/make",
      body: bytes ?? (await photo()),
      contentType: "image/png",
    }),
  );

describe("[ADR-0445] something you photograph comes alive", () => {
  it("draws one picture, changes nothing until it is chosen, then draws the other ten", async () => {
    const { h, phone, prompts, settled, stored, spent } = await studio();
    const answer = await make(h, phone);
    expect(answer.statusCode, answer.body).toBe(200);
    const { look, frame } = answer.json<DeviceFreshLook>();
    expect(prompts).toHaveLength(1);
    expect(frame.side).toBeGreaterThan(0.3);
    expect(new Set(Object.values(look.pictures ?? {})).size).toBe(1);

    const before = await looks(h, phone);
    await settled();
    expect(before).toMatchObject({ current: "sunflower", making: { company: "Meta" } });
    expect(before.looks.map(({ id }) => id)).not.toContain(look.id);
    expect(prompts).toHaveLength(1);

    const chosen = await post(h, phone, "looks/choose", { look: look.id });
    expect(chosen.json()).toMatchObject({ current: look.id });
    await settled();
    expect(prompts).toHaveLength(11);
    for (const change of Object.values(LOOK_MOODS))
      expect(prompts.filter((prompt) => prompt.includes(change))).toHaveLength(1);
    expect((await stored())[0]?.pictures.map(({ picture }) => picture).sort()).toEqual(
      [...LOOK_PICTURES].sort(),
    );
    expect(await spent()).toBe(11 * PRICE);

    const worn = (await looks(h, phone)).looks.find(({ id }) => id === look.id);
    const idle = await get(h, phone, `looks/pictures/${worn?.pictures?.idle}`);
    expect(idle.statusCode).toBe(200);
    expect(await sharp(idle.rawPayload).metadata()).toMatchObject({ width: 720, hasAlpha: true });
    expect(worn?.pictures?.hold).not.toBe(worn?.pictures?.idle);
    await h.repository.close();
  });

  it("really deletes a look with every picture of it and goes back to the sunflower", async () => {
    const { h, phone, settled, stored } = await studio();
    const { look } = (await make(h, phone)).json<DeviceFreshLook>();
    await post(h, phone, "looks/choose", { look: look.id });
    await settled();
    const [kept] = await stored();
    const refs = [kept?.drawnRef, ...(kept?.pictures ?? []).map(({ contentRef }) => contentRef)];
    const payloads = h.repository.payloadStore(ownerId, agentId);
    for (const ref of refs) expect(await payloads.get(ref as string)).toBeDefined();

    const left = await post(h, phone, "looks/delete", { look: look.id });
    expect(left.json()).toMatchObject({ current: "sunflower" });
    expect(await stored()).toEqual([]);
    for (const ref of refs) expect(await payloads.get(ref as string)).toBeUndefined();
    expect((await get(h, phone, `looks/pictures/${look.pictures?.idle}`)).statusCode).toBe(404);
    expect((await post(h, phone, "looks/delete", { look: "sunflower" })).statusCode).toBe(404);
    await h.repository.close();
  });

  it("does not draw what may not be used, and says why", async () => {
    const { h, phone, prompts, stored, spent } = await studio({
      judged: () => "someone_elses_character",
    });
    const answer = await make(h, phone);
    expect(answer.statusCode).toBe(422);
    expect(answer.json()).toEqual({
      code: "LOOK_NOT_ALLOWED",
      refusal: "someone_elses_character",
    });
    expect([prompts, await stored(), await spent()]).toEqual([[], [], 0]);
    await h.repository.close();
  });

  it("looks at the drawing too, and keeps nothing when it turns out wrong twice", async () => {
    const { h, phone, prompts, stored } = await studio({
      judged: (asked) => (asked === 1 ? "allowed" : "gory"),
    });
    expect((await make(h, phone)).json()).toEqual({ code: "LOOK_NOT_ALLOWED", refusal: "gory" });
    expect(prompts).toHaveLength(2);
    expect(await stored()).toEqual([]);
    await h.repository.close();
  });

  it("does not draw while nobody can look at the picture first", async () => {
    const { h, phone, prompts, failures } = await studio({ judged: () => null });
    const answer = await make(h, phone);
    expect([answer.statusCode, answer.json()]).toEqual([503, { code: "LOOK_NOT_DRAWN" }]);
    expect(prompts).toEqual([]);
    expect(failures).toEqual([{ step: "make", code: "JUDGMENT_REFUSED_402" }]);
    await h.repository.close();
  });

  it("redraws a mood that came out wrong once, and shows the calm picture when it fails again", async () => {
    const isSad = (prompt: string) => prompt.includes(LOOK_MOODS.sad);
    const isCheer = (prompt: string) => prompt.includes(LOOK_MOODS.cheer);
    const { h, phone, prompts, settled } = await studio({
      draw: (prompt, asked) =>
        isSad(prompt) || (isCheer(prompt) && asked === 1)
          ? refused
          : drawn(prompt.startsWith(ALIVE) ? CALM : HOLDING),
    });
    const { look } = (await make(h, phone)).json<DeviceFreshLook>();
    await post(h, phone, "looks/choose", { look: look.id });
    await settled();
    const shown = (await looks(h, phone)).looks.find(({ id }) => id === look.id)?.pictures;
    expect(shown?.sad).toBe(shown?.idle);
    expect(shown?.cheer).not.toBe(shown?.idle);
    await settled();
    expect(prompts.filter(isSad)).toHaveLength(2);
    expect(prompts.filter(isCheer)).toHaveLength(2);
    await h.repository.close();
  });

  it("finishes the moods later when the maker was down", async () => {
    let down = true;
    const { h, phone, clock, prompts, settled, stored } = await studio({
      draw: (prompt) =>
        prompt.startsWith(ALIVE) ? drawn(CALM) : down ? { status: 500, body: "" } : drawn(HOLDING),
    });
    const { look } = (await make(h, phone)).json<DeviceFreshLook>();
    await post(h, phone, "looks/choose", { look: look.id });
    await settled();
    expect((await stored())[0]?.pictures).toHaveLength(1);
    expect(prompts).toHaveLength(11);
    down = false;
    await looks(h, phone);
    await settled();
    expect(prompts).toHaveLength(11);
    clock.advance(11 * 60_000);
    await looks(h, phone);
    await settled();
    expect((await stored())[0]?.pictures).toHaveLength(LOOK_PICTURES.length);
    await h.repository.close();
  });

  it("forgets a picture nobody chose", async () => {
    const { h, phone, clock, stored } = await studio();
    const { look } = (await make(h, phone)).json<DeviceFreshLook>();
    await looks(h, phone);
    expect(await stored()).toHaveLength(1);
    clock.advance(61 * 60_000);
    await looks(h, phone);
    expect(await stored()).toEqual([]);
    expect((await post(h, phone, "looks/choose", { look: look.id })).statusCode).toBe(404);
    await h.repository.close();
  });

  it("stops at the month's money and refuses what is not a picture", async () => {
    const { h, phone, prompts } = await studio({ mostUsdCentsAMonth: 11 });
    expect((await make(h, phone, new TextEncoder().encode("words"))).json()).toEqual({
      code: "LOOK_PHOTO_UNREADABLE",
    });
    expect(prompts).toEqual([]);
    expect((await make(h, phone)).statusCode).toBe(200);
    const again = await make(h, phone);
    expect([again.statusCode, again.json()]).toEqual([409, { code: "LOOK_MONTH_USED_UP" }]);
    expect(prompts).toHaveLength(1);
    await h.repository.close();
  });

  it("offers nothing to make when no maker is set up", async () => {
    const h = await harness();
    const phone = await pairAndConfirm(h);
    expect((await looks(h, phone)).making).toBeNull();
    expect((await make(h, phone)).statusCode).toBe(503);
    await h.repository.close();
  });
});
