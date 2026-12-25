import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { EgressReview } from "@himawari-agent/runtime-sandbox/computers";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  agreedOrReviewed,
  productionEgressReview,
} from "../../apps/agent-service/src/production-egress-review.js";
import {
  type EgressReviewChannel,
  EgressReviewDesk,
} from "../../packages/runtime-sandbox/src/user-computer/egress-review.ts";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";
import { type AskedJudgment, startJudgmentService } from "../fixtures/judgment-service.js";

const OWNER = "owner-1";
const cleanups: (() => Promise<unknown> | unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const submission = (url: string) => ({
  line: { ownerId: OWNER, project: "shop", line: "one" },
  method: "POST",
  url,
  contentType: null,
  body: "",
  bodyIsText: true,
  bodyTruncated: false,
});

async function judgeAnswering(answer: (asked: AskedJudgment) => unknown) {
  const service = await startJudgmentService({
    kinds: ["webRequest"],
    settings: { minConfidence: 900 },
    answer,
  });
  cleanups.push(() => service.close());
  return service;
}

async function deskAsking(review: EgressReview): Promise<EgressReviewDesk> {
  const directory = await mkdtemp(path.join(tmpdir(), "egress-review-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const desk = new EgressReviewDesk(5_000);
  const socketPath = path.join(directory, "computers.sock");
  const server = await serveUserComputers(
    {
      reviewEgress: (ownerId: string, channel: EgressReviewChannel) =>
        desk.attach(ownerId, channel),
    } as never,
    socketPath,
  );
  cleanups.push(() => server.close());
  const stop = new AbortController();
  cleanups.push(() => stop.abort());
  new UserComputerClient(socketPath).reviewEgress(OWNER, review, stop.signal);
  return desk;
}

describe("[ADR-0376] Himawari decides what an online computer may submit", () => {
  it("lets a lookup out, and keeps back what leaves something behind, what it is unsure of and what it could not ask about", async () => {
    const { judge, asked } = await judgeAnswering(({ data }) => {
      const url = String(data["url"]);
      if (url.endsWith("/down")) return null;
      if (url.endsWith("/order")) return { choice: "leaves", confidence: 99 };
      return { choice: "nothing", confidence: url.endsWith("/unsure") ? 70 : 99 };
    });
    const desk = await deskAsking(productionEgressReview(judge));
    const { signal } = new AbortController();
    const verdicts = await Promise.all(
      ["search", "order", "unsure", "down"].map((page) =>
        desk.review(submission(`https://shop.example/${page}`), signal),
      ),
    );
    const leaves = { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" };
    expect(verdicts).toEqual([
      { action: "allow" },
      leaves,
      leaves,
      { action: "deny", reason: "NOT_JUDGED" },
    ]);
    const lookup = asked.find(({ data }) => data["url"] === "https://shop.example/search");
    expect(lookup?.data).toEqual({
      method: "POST",
      url: "https://shop.example/search",
      contentType: null,
      readable: true,
      onlyStart: false,
      body: "",
    });
    expect(JSON.stringify(asked)).not.toContain(OWNER);
  });

  it("shows the judge the start of a body too long to send, and says it is only the start", async () => {
    const { judge, asked } = await judgeAnswering(() => ({ choice: "leaves", confidence: 95 }));
    const body = `开头${"字\n".repeat(20_000)}`;

    await productionEgressReview(judge)(
      { ...submission("https://shop.example/search"), body },
      new AbortController().signal,
    );

    const { body: shown, onlyStart } = asked[0]?.data as { body: string; onlyStart: boolean };
    expect(onlyStart).toBe(true);
    expect(body.startsWith(shown)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(asked[0]?.data))).toBeGreaterThan(32_000);
  });

  it("lets out what the owner agreed to without asking again; anything else, or an agreement it cannot read, still goes to the judge", async () => {
    const desk = await deskAsking(
      agreedOrReviewed(
        async (line, url) => {
          if (url.endsWith("/broken")) throw new Error("store away");
          return line.line === "one" && url.startsWith("https://pages.example/");
        },
        async () => ({ action: "deny", reason: "LEAVES_SOMETHING_BEHIND" }),
      ),
    );
    const { signal } = new AbortController();
    const verdicts = await Promise.all(
      [
        "https://pages.example/publish",
        "https://shop.example/publish",
        "https://x.example/broken",
      ].map((url) => desk.review(submission(url), signal)),
    );
    expect(verdicts.map(({ action }) => action)).toEqual(["allow", "deny", "deny"]);
  });

  it("lets nothing out when no judge is configured", async () => {
    const desk = await deskAsking(productionEgressReview(undefined));
    expect(
      await desk.review(submission("https://shop.example/search"), new AbortController().signal),
    ).toEqual({ action: "deny", reason: "NOT_JUDGED" });
  });
});
