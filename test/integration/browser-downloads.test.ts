import { createServer, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approveThenUse,
  CALL_MS,
  call,
  computer,
  installBrowserToolHarness,
  refOf,
  type SavedDownload,
  savedDownloads,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const SITE = "http://downloads.invalid";
const PAGE_WAIT_MS = 6_000;
const ACTION_WAIT_MS = 3_000;
const QUIET_MS = 300;
const STEP_LIMIT_MS = 30_000;
const LIMIT_BYTES = 512 * 1024;
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);
const CSV = Buffer.from("item,price\nsunflower,¥1200\n", "utf8");
const BIG = Buffer.alloc(300 * 1024, "sunflower ");

let pageServer: Server;

function file(response: ServerResponse, bytes: Buffer, type: string, name?: string) {
  response.writeHead(200, {
    "content-type": type,
    "content-length": String(bytes.length),
    ...(name ? { "content-disposition": `attachment; filename="${name}"` } : {}),
  });
  response.end(bytes);
}

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (!request.headers["proxy-authorization"]) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="egress"' });
      response.end();
      return;
    }
    const { pathname } = new URL(request.url ?? "/", SITE);
    if (pathname === "/bill.pdf") return file(response, PDF, "application/pdf");
    if (pathname === "/prices") return file(response, CSV, "text/csv", "price list.csv");
    if (pathname === "/big") return file(response, BIG, "text/plain", "big.txt");
    if (pathname === "/huge") {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="huge.bin"',
      });
      const more = setInterval(() => response.write(Buffer.alloc(128 * 1024, 1)), 50);
      response.on("close", () => clearInterval(more));
      return;
    }
    if (pathname === "/stalled") {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": 'attachment; filename="stalled.bin"',
        "content-length": "4096",
      });
      response.write(Buffer.alloc(16, 1));
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>files</title><p>files here</p>
      <a href="/prices">Prices</a> <a href="/bill.pdf">Bill</a>
      <a href="/bill.pdf" target="_blank">Bill in a new tab</a>
      <a href="/huge">Huge</a> <a href="/stalled">Stalled</a> <a href="/big">Big</a>
      <button onclick="const a = document.createElement('a'); a.href = window.URL.createObjectURL(new Blob(['made in the page'])); a.download = 'made.txt'; document.body.append(a); a.click();">Export</button>`);
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  computer.pageProxy = `http://job:secret@127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

interface Download {
  readonly id?: string;
  readonly name: string;
  readonly bytes?: number;
  readonly problem?: string;
}

interface Answer {
  readonly ok: boolean;
  readonly page?: { readonly url: string; readonly title: string };
  readonly text?: string;
  readonly downloads?: readonly Download[];
  readonly data?: string;
  readonly bytes?: number;
  readonly error?: { readonly code: string; readonly detail?: string };
  readonly ms: number;
}

async function step(request: Record<string, unknown>): Promise<Answer> {
  const started = Date.now();
  const result = await computer.run(
    [],
    new TextEncoder().encode(
      JSON.stringify({
        profile: "owner",
        timeoutMs: STEP_LIMIT_MS,
        navigationTimeoutMs: PAGE_WAIT_MS,
        actionTimeoutMs: ACTION_WAIT_MS,
        settleMs: QUIET_MS,
        slowAfterMs: 8_000,
        reopenAfterMs: 20_000,
        giveUpAfterMs: 30_000,
        maxTextChars: 20_000,
        maxDownloadBytes: LIMIT_BYTES,
        ...request,
      }),
    ),
    new Date(Date.now() + STEP_LIMIT_MS).toISOString(),
  );
  const answer = new TextDecoder().decode(result.stdout);
  if (!answer) throw new Error(`the step never answered: ${JSON.stringify(request)}`);
  return { ...(JSON.parse(answer) as Omit<Answer, "ms">), ms: Date.now() - started };
}

const open = (page: string) => step({ action: "open", url: `${SITE}${page}` });

async function press(name: string, role = "link") {
  const shown = await open("/files");
  return step({
    action: "click",
    ref: refOf(shown.text ?? "", new RegExp(`^${role} ${name}$`, "u")),
  });
}

async function bring(download: Download | undefined, length: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const part = await step({ action: "download", id: download?.id, offset, length });
    expect(part).toMatchObject({ ok: true, bytes: download?.bytes });
    const bytes = Buffer.from(part.data ?? "", "base64");
    parts.push(bytes);
    offset += bytes.length;
    if (offset >= (part.bytes ?? 0)) return Buffer.concat(parts);
  }
}

describe("Himawari gets the files a page gives", () => {
  it.each([
    ["Prices", "link", "price list.csv", CSV],
    ["Bill", "link", "bill.pdf", PDF],
    ["Bill in a new tab", "link", "bill.pdf", PDF],
    ["Export", "button", "made.txt", Buffer.from("made in the page")],
  ])(
    "[I-261220-qou7] tells that pressing %s brought a file, and hands it over whole",
    async (link, role, name, bytes) => {
      const pressed = await press(link, role);
      expect(pressed.text).toContain("files here");
      expect(pressed.downloads).toEqual([{ id: expect.any(String), name, bytes: bytes.length }]);
      const [download] = pressed.downloads ?? [];
      expect((await bring(download, 100)).equals(bytes)).toBe(true);
      expect(
        await step({ action: "download", id: download?.id, offset: 0, length: 100 }),
      ).toMatchObject({ ok: false, error: { code: "BROWSER_DOWNLOAD_UNKNOWN" } });
      expect((await step({ action: "read" })).downloads).toBeUndefined();
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] opens the address of a PDF as a file, not as a blank page or a failure",
    async () => {
      const opened = await open("/bill.pdf");
      expect(opened).toMatchObject({
        ok: true,
        downloads: [{ name: "bill.pdf", bytes: PDF.length }],
      });
      expect((await bring(opened.downloads?.[0], LIMIT_BYTES)).equals(PDF)).toBe(true);
      expect((await open("/files")).text).toContain("files here");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] stops a file that is too large or never ends, and says so",
    async () => {
      const huge = await press("Huge");
      expect(huge.downloads).toEqual([{ name: "huge.bin", problem: "too large" }]);
      const stalled = await press("Stalled");
      expect(stalled.downloads).toEqual([{ name: "stalled.bin", problem: "not finished" }]);
      expect(stalled.ms).toBeLessThan(PAGE_WAIT_MS + ACTION_WAIT_MS * 2);
      expect((await press("Prices")).downloads?.[0]?.name).toBe("price list.csv");
    },
    CALL_MS,
  );

  it(
    "[I-261220-qou7] puts the file where Himawari works and shows what came of it, in the public browser and in the owner's",
    async () => {
      savedDownloads.length = 0;
      const url = `${SITE}/files`;
      const shown = (await use(call("open", { action: "open", url }))).value as { text: string };
      const got = (
        await use(call("big", { action: "click", ref: refOf(shown.text, /^link Big$/u) }))
      ).value as { files: unknown; note: string };
      expect(savedDownloads.map(({ name }) => name)).toEqual(["big.txt"]);
      expect(Buffer.from((savedDownloads[0] as SavedDownload).bytes).equals(BIG)).toBe(true);
      expect(got.files).toEqual([{ name: "big.txt", saved: "saved big.txt" }]);
      expect(got.note).toContain("files");
      const owned = (
        await approveThenUse(
          call("owner-pdf", { action: "open", browser: "owner", url: `${SITE}/bill.pdf` }),
        )
      ).value as { files: unknown };
      expect(owned.files).toEqual([{ name: "bill.pdf", saved: "saved bill.pdf" }]);
    },
    CALL_MS,
  );
});
