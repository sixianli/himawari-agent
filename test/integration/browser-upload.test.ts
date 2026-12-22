import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  browserTools,
  CALL_MS,
  call,
  computer,
  computerFiles,
  installBrowserToolHarness,
  pending,
  refOf,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://upload.invalid";
const RESUME = "documents/履历 2026.pdf";
const PHOTO = "photos/sunflower.png";
const LARGE = "exports/large.bin";
const PAGE = `<!doctype html><title>upload</title>
  <form method="post" action="/send" enctype="multipart/form-data">
    <label>Resume <input type="file" name="resume" required></label>
    <input type="file" name="photo" id="photo" hidden>
    <button type="button" onclick="photo.click()">Add a photo</button>
    <button type="button" onclick="setTimeout(() => photo.click(), 400)">Add a photo slowly</button>
    <button type="button" onclick="out.textContent = 'plain press'">Plain</button>
    <button>Send</button>
  </form><p id="out"></p>
  <script>photo.onchange = () => { out.textContent = "photo " + photo.files[0].name + " " + photo.files[0].size; };</script>`;

let pageServer: Server;
let steps = 0;
let received: Buffer = Buffer.alloc(0);

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

beforeAll(async () => {
  pageServer = createServer(async (request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.method === "POST") {
      received = await bodyOf(request);
      response.end("<title>sent</title><p>We have your files</p>");
      return;
    }
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  computerFiles.set(RESUME, Buffer.from("%PDF-1.4 the owner's resume"));
  computerFiles.set(PHOTO, Buffer.alloc(5000, 7));
  computerFiles.set(LARGE, Buffer.from(Array.from({ length: 700_000 }, (_, at) => at % 251)));
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  computerFiles.clear();
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

const quick = () =>
  browserTools({ actionTimeoutMs: 2_000, maxOutputBytes: 512 * 1024, maxTextChars: 5_000 });
let asked: Record<string, unknown>[] = [];

async function act(args: Record<string, unknown>): Promise<string> {
  steps += 1;
  const step = call(`upload-${steps}`, args);
  const tools = quick();
  const result = await use(step, tools).catch(async (error: unknown) => {
    if (!(error instanceof Stopped)) throw error;
    const approval = await pending();
    asked.push(approval as unknown as Record<string, unknown>);
    await respond(approval, "approved");
    return use(step, tools);
  });
  return (result.value as { text: string }).text;
}

const open = () => act({ action: "open", url: `${SITE}/form` });
const press = (text: string, pattern: RegExp, file?: string) =>
  act({ action: "click", ref: refOf(text, pattern), ...(file ? { file } : {}) });

describe("Himawari hands a file in its computer to a web page", () => {
  it(
    "[I-261220-qou7] chooses files behind a file field and behind a button, and the site receives them whole after the owner agrees",
    async () => {
      let text = await open();
      expect(text).toMatch(/file "Resume" \(no file chosen\)/u);
      asked = [];
      text = await press(text, /^file Resume$/u, RESUME);
      expect(asked).toHaveLength(1);
      expect(JSON.stringify(asked[0])).toContain("履历 2026.pdf");
      expect(text).toMatch(/file "Resume" \(chosen "履历 2026\.pdf"\)/u);
      expect(await press(text, /^button Add a photo$/u, PHOTO)).toContain(
        "photo sunflower.png 5000",
      );
      text = await press(text, /^button Add a photo slowly$/u, LARGE);
      expect(text).toContain("photo large.bin 700000");
      expect(await press(text, /^button Send$/u)).toContain("We have your files");
      expect(received.includes(Buffer.from("%PDF-1.4 the owner's resume"))).toBe(true);
      expect(received.includes(Buffer.from('filename="履历 2026.pdf"'))).toBe(true);
      expect(received.includes(computerFiles.get(LARGE) as Buffer)).toBe(true);
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] says a page wants a file, that a file is missing, or that a button takes none",
    async () => {
      const text = await open();
      for (const button of [/^file Resume$/u, /^button Add a photo$/u])
        await expect(press(text, button)).rejects.toMatchObject({
          code: "BROWSER_FILE_WANTED",
          note: expect.stringContaining("file"),
        });
      asked = [];
      await expect(press(text, /^file Resume$/u, "documents/none.pdf")).rejects.toMatchObject({
        code: "BROWSER_FILE_NOT_READ",
        note: expect.stringContaining("FILE_NOT_FOUND"),
      });
      expect(asked).toEqual([]);
      await expect(press(text, /^button Plain$/u, RESUME)).rejects.toMatchObject({
        code: "BROWSER_ACTION_FAILED",
        note: expect.stringContaining("did not ask for a file"),
      });
      await expect(
        act({ action: "type", ref: refOf(text, /^file Resume$/u), text: RESUME }),
      ).rejects.toMatchObject({ code: "BROWSER_FILE_WANTED" });
      await expect(
        act({ action: "open", url: `${SITE}/form`, file: RESUME }),
      ).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
    },
    CALL_MS,
  );
});
