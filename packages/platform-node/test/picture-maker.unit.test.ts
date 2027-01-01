import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ImagesApiPictureMaker, PICTURE_MAKER_ERROR_CODES } from "../src/picture-maker.js";

const DRAWN = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
const PICTURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);

describe("ImagesApiPictureMaker", () => {
  let server: Server | undefined;

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function makerAnswering(
    answer: { readonly status: number; readonly body: string } | null,
    timeoutMs = 5_000,
  ) {
    const asked: { request: IncomingMessage; form: FormData }[] = [];
    server = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", async () => {
        const form = await new Response(Buffer.concat(parts), {
          headers: { "content-type": request.headers["content-type"] ?? "" },
        }).formData();
        asked.push({ request, form });
        if (answer) response.writeHead(answer.status).end(answer.body);
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const maker = new ImagesApiPictureMaker({
      configuration: {
        company: "Meta",
        baseUrl: `http://127.0.0.1:${port}/v1/`,
        secretRef: "picture-maker-key",
        model: "muse-image-2.0",
        size: "1024x1024",
        timeoutMs,
        usdMicrosPerPicture: 10_000,
        mostUsdCentsAMonth: 300,
      },
      key: async () => "the-key",
    });
    return {
      asked,
      redraw: () =>
        maker.redraw({ picture: PICTURE, mediaType: "image/png", prompt: "画一只杯子" }),
    };
  }

  it("sends one picture with a fixed size and count, and gives back the drawing", async () => {
    const { asked, redraw } = await makerAnswering({
      status: 200,
      body: JSON.stringify({ data: [{ b64_json: Buffer.from(DRAWN).toString("base64") }] }),
    });

    expect(await redraw()).toEqual(DRAWN);

    expect(asked).toHaveLength(1);
    const [{ request, form }] = asked as [(typeof asked)[number]];
    expect([request.method, request.url]).toEqual(["POST", "/v1/images/edits"]);
    expect(request.headers.authorization).toBe("Bearer the-key");
    const { image, ...words } = Object.fromEntries(form);
    expect(words).toEqual({
      model: "muse-image-2.0",
      prompt: "画一只杯子",
      size: "1024x1024",
      n: "1",
      output_format: "webp",
    });
    expect((image as File).type).toBe("image/png");
    expect(new Uint8Array(await (image as File).arrayBuffer())).toEqual(PICTURE);
  });

  it.each([
    {
      status: 400,
      body: JSON.stringify({ error: { code: "content_policy_violation" } }),
      code: PICTURE_MAKER_ERROR_CODES.REFUSED,
    },
    {
      status: 400,
      body: JSON.stringify({ error: { code: "invalid_size" } }),
      code: PICTURE_MAKER_ERROR_CODES.FAILED,
    },
    { status: 429, body: "slow down", code: PICTURE_MAKER_ERROR_CODES.BUSY },
    { status: 500, body: "<html>", code: PICTURE_MAKER_ERROR_CODES.FAILED },
    { status: 200, body: "{}", code: PICTURE_MAKER_ERROR_CODES.UNRECOGNIZED },
  ])("tells $code apart from a $status answer", async ({ status, body, code }) => {
    const { redraw } = await makerAnswering({ status, body });
    await expect(redraw()).rejects.toMatchObject({ code });
  });

  it("gives up when nothing comes back in time", async () => {
    const { redraw } = await makerAnswering(null, 200);
    await expect(redraw()).rejects.toMatchObject({ code: PICTURE_MAKER_ERROR_CODES.TIMEOUT });
  });
});
