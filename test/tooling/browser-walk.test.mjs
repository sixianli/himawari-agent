import { createServer } from "node:http";
import { parseOwnerIntentDecision } from "@himawari-agent/application";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatFor, decisionFrom } from "../../scripts/operations/browser-walk/decisions.mjs";
import { oneColour } from "../../scripts/operations/browser-walk/picture.mjs";
import {
  answersWithAPage,
  popularSites,
  sentencesOf,
  sitesOf,
} from "../../scripts/operations/browser-walk/questions.mjs";
import { launchChromium } from "../fixtures/chromium-launch.ts";

const PAGES = {
  "fine.example": ["text/html; charset=utf-8", "<title>fine</title>"],
  "alsofine.example": ["text/html", "<title lang='en'>also fine</title>"],
  "machine.example": ["application/json", "{}"],
  "untitled.example": ["text/html", "<title></title>"],
  "adult.example": ["text/html", "<title>adult</title>"],
};

let server;
let port = 0;
let ranking = Object.keys(PAGES);

beforeAll(async () => {
  server = createServer((request, response) => {
    const host = request.headers["x-asked-host"];
    const { pathname, searchParams } = new URL(request.url, "http://local");
    if (pathname === "/latest") return response.end(JSON.stringify({ list_id: "L1" }));
    if (pathname === "/download/L1/1000")
      return response.end(ranking.map((name, at) => `${at + 1},${name}`).join("\r\n"));
    if (pathname === "/dns")
      return response.end(
        JSON.stringify({
          Answer: [
            { data: searchParams.get("name") === "adult.example" ? "0.0.0.0" : "192.0.2.1" },
          ],
        }),
      );
    const [type, body] = PAGES[host] ?? [];
    if (!type) return response.writeHead(503).end();
    response.writeHead(200, { "content-type": type });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

const settings = () => ({
  popularList: `http://127.0.0.1:${port}/latest`,
  familyFilter: `http://127.0.0.1:${port}/dns`,
  popularAmongTop: 1000,
  popularSites: 3,
  answerWithinMs: 5_000,
  fetch: (address, options) => {
    const url = new URL(address);
    return url.hostname === "127.0.0.1"
      ? fetch(url, options)
      : fetch(`http://127.0.0.1:${port}/`, {
          ...options,
          headers: { ...options.headers, "x-asked-host": url.hostname },
        });
  },
});

describe("[ADR-0392] what the daily browser walk asks", () => {
  it("asks the sites the owner opened, newest first and once each, without anything after the host", () => {
    const open = (url) => ({ action: "open", url });
    expect(
      sitesOf(
        [
          { steps: [open("https://b.example/orders?id=7")], endedAt: "https://login.example/x" },
          { steps: [open("https://a.example/"), { action: "click", url: null }], endedAt: null },
          { steps: [{ action: "read", url: null }], endedAt: "http://c.example/cart" },
          { steps: [open("https://b.example/")], endedAt: null },
          { steps: [open("javascript:alert(1)"), open("not a link")], endedAt: null },
          { steps: [open("https://d.example/")], endedAt: null },
        ],
        3,
      ),
    ).toEqual(["https://b.example/", "https://a.example/", "http://c.example/"]);
  });

  it("says again only what he said to look at a page, the newest first and each once", () => {
    const use = (said, ...actions) => ({ said, steps: actions.map((action) => ({ action })) });
    const uses = [
      use("buy it", "open", "click"),
      use("open the news", "open", "read"),
      use("what does it say", "read"),
      use("open the news", "open"),
      use("open the map", "open", "screenshot"),
      use("open the weather", "open", "back"),
    ];
    const said = (most, pick) => sentencesOf(uses, most, pick).map((entry) => entry.said);
    expect(said(2, () => 0)).toEqual(["open the news", "open the map"]);
    expect(said(2, (count) => count - 1)).toEqual(["open the news", "open the weather"]);
    expect(said(9, () => 0)).toHaveLength(3);
    expect(sentencesOf([uses[0], uses[2]], 2)).toEqual([]);
  });

  it("draws popular sites that show a page, leaving out blocked ones, machines and ones already asked", async () => {
    const found = await popularSites(settings(), []);
    expect(found.sort()).toEqual(["https://alsofine.example/", "https://fine.example/"]);
    expect(await popularSites(settings(), ["https://fine.example/"])).toEqual([
      "https://alsofine.example/",
    ]);
    ranking = [];
    await expect(popularSites(settings())).rejects.toThrow("empty");
  });

  it("[reverse] does not take a site for reachable when it answers with an error or no page", async () => {
    const asked = { answerWithinMs: 5_000, fetch: settings().fetch };
    expect(await answersWithAPage("https://fine.example/", asked)).toBe(true);
    for (const host of ["gone.example", "machine.example", "untitled.example"])
      expect(await answersWithAPage(`https://${host}/`, asked)).toBe(false);
  });
});

describe("[ADR-0392] whether the phone shows a blank picture", () => {
  it("tells a page of one colour from a page with words, whatever the colour", async () => {
    const browser = await launchChromium(chromium);
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const blank = async (body) => {
        await page.setContent(body);
        await page.evaluate(
          () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
        );
        const channel = await page.context().newCDPSession(page);
        const picture = new Promise((resolve) =>
          channel.once("Page.screencastFrame", ({ data }) => resolve(data)),
        );
        await channel.send("Page.startScreencast", { format: "jpeg", quality: 30 });
        const answer = oneColour(await picture);
        await channel.detach();
        return answer;
      };
      expect(await blank("")).toBe(true);
      expect(await blank("<body style='background:#123456'>")).toBe(true);
      expect(await blank("<p>hello</p>")).toBe(false);
      expect(await blank("<body style='background:linear-gradient(red, blue)'>")).toBe(false);
    } finally {
      await browser.close();
    }
  });

  it("[reverse] refuses to call something that is not a JPEG blank or not", () => {
    expect(() => oneColour(Buffer.from("no picture").toString("base64"))).toThrow("not a JPEG");
  });
});

describe("[ADR-0392] the plan's model answers what the decision model is asked in the real one", () => {
  const asked = {
    model: "claude-2/sunflower",
    questions: [
      {
        type: "choice",
        name: "owner_intent",
        instructions: "用户有没有点名要用这个网站？",
        choices: [{ value: "explicit" }, { value: "not_explicit" }],
      },
    ],
    input: [
      { role: "user", content: [{ type: "input_json", data: { page: "https://a.example/" } }] },
    ],
  };
  const said = (content) => ({ choices: [{ message: { content } }] });

  it("asks the same question about the same material", () => {
    const { model, messages } = chatFor(asked);
    expect(model).toBe("claude-2/sunflower");
    expect(messages.at(-1).content).toContain("用户有没有点名要用这个网站？");
    expect(messages.at(-1).content).toContain("https://a.example/");
  });

  it("gives the answer in the form the decision model gives it", () => {
    const answer = decisionFrom(
      asked,
      said('```{"owner_intent":{"choice":"explicit","confidence":0.97}}```'),
    );
    expect(parseOwnerIntentDecision(answer, asked.model)).toMatchObject({
      verdict: "explicit",
      confidence: 970,
    });
  });

  it("[reverse] makes no answer up when the model gives none of the choices", () => {
    for (const content of ["", "explicit", '{"owner_intent":{"choice":"fine"}}'])
      expect(() => decisionFrom(asked, said(content))).toThrow("no answer to owner_intent");
  });
});
