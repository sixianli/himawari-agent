import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { SubmissionDecision } from "@himawari-agent/platform-node";
import { UserComputerClient } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  egressReview,
  productionEgressReview,
} from "../../apps/agent-service/src/production-egress-review.js";
import {
  type EgressReviewChannel,
  EgressReviewDesk,
} from "../../packages/runtime-sandbox/src/user-computer/egress-review.ts";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";

const MODEL = "typesafe-ai/jev";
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

async function judge(): Promise<{ readonly baseUrl: string; readonly shown: string[] }> {
  const shown: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      const { data } = JSON.parse(body).input[0].content[0];
      shown.push(JSON.stringify(data));
      if (data.url.endsWith("/down")) {
        response.writeHead(503).end();
        return;
      }
      const nothing = data.url.endsWith("/search") ? 0.99 : data.url.endsWith("/unsure") ? 0.7 : 0;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          model: MODEL,
          answers: [
            {
              type: "choice",
              name: "submission",
              choice: nothing >= 0.5 ? "nothing" : "leaves",
              confidence: Math.max(nothing, 1 - nothing),
              probabilities: { nothing, leaves: 1 - nothing },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, shown };
}

async function deskAsking(review: ReturnType<typeof egressReview>): Promise<EgressReviewDesk> {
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
    const { baseUrl, shown } = await judge();
    const check = new SubmissionDecision({ model: MODEL, apiKey: async () => "k", baseUrl });
    const desk = await deskAsking(egressReview(check, { minConfidence: 900, timeoutMs: 2_000 }));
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
    expect(shown.join()).not.toContain(OWNER);
  });

  it("lets nothing out when no judge is configured", async () => {
    const desk = await deskAsking(
      productionEgressReview({ configuration: {} as never, secretSource: {} as never }),
    );
    expect(
      await desk.review(submission("https://shop.example/search"), new AbortController().signal),
    ).toEqual({ action: "deny", reason: "NOT_JUDGED" });
  });
});
