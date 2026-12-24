import { EnvHttpProxyAgent } from "undici";
import { afterAll, describe, expect, it } from "vitest";
import { createProductionHostWeb } from "../../apps/agent-service/src/production-host-web.js";

const LONG_PAGE = "https://www.rfc-editor.org/rfc/rfc2045.txt";
const FIRST_WORDS = "Request for Comments: 2045";
const LAST_WORDS = "[Page 31]";
const SERVICE_AWAY = new Set([
  "WEB_FETCH_RATE_LIMITED",
  "WEB_FETCH_TIMEOUT",
  "WEB_FETCH_UNAVAILABLE",
]);

const dispatcher = new EnvHttpProxyAgent();
afterAll(() => dispatcher.close());

const web = createProductionHostWeb({
  secrets: { resolve: async () => "unused-fixture-credential" },
  dispatcher,
});

async function readToTheEnd(maximumBytes: number): Promise<string | null> {
  let text = "";
  let offset = 0;
  for (let calls = 0; calls < 6; calls += 1) {
    const outcome = await web.execute({
      tool: "web_fetch",
      arguments: { url: LONG_PAGE, offset },
      providers: ["exa-public"],
      secrets: [],
      maximumBytes,
    });
    if (!outcome.ok && SERVICE_AWAY.has(outcome.code ?? "")) return null;
    expect(outcome.ok, outcome.output).toBe(true);
    const page = JSON.parse(outcome.output) as {
      markdown: string;
      truncated: boolean;
      nextOffset?: number;
    };
    text += page.markdown;
    if (!page.truncated) return text;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset as number;
  }
  throw new Error("page never finished");
}

describe("[I-261224-dllh] web_fetch on a real page longer than one answer of the fetch service", () => {
  it.each([102_400, 30_000])(
    "never calls the page finished before its last words, reading %i bytes at a time",
    async (maximumBytes) => {
      const text = await readToTheEnd(maximumBytes);
      if (text === null) return;
      expect(text).toContain(FIRST_WORDS);
      expect(text).toContain(LAST_WORDS);
      expect(text).not.toMatch(/\[Showing characters/u);
    },
    120_000,
  );
});
