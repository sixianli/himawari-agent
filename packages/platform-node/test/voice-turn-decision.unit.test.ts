import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { VoiceTurnDecision, voiceTurnRequestBody } from "../src/voice-turn-decision.js";

const MODEL = "typesafe-ai/jev";
const servers: Server[] = [];
const turn = {
  owner: { text: "提醒我明天还款", alsoHeard: ["提醒我明天还宽"] },
  reply: "好，记下了。",
  before: [{ owner: "早上好", reply: null }],
};

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function judge(status: number, body: unknown, waitMs = 5000, answerAfterMs = 0) {
  const seen: { authorization: string | undefined; url: string | undefined }[] = [];
  const server = createServer((request, response) => {
    seen.push({ authorization: request.headers.authorization, url: request.url });
    request.resume();
    request.on("end", () =>
      setTimeout(() => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      }, answerAfterMs),
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const decision = new VoiceTurnDecision({
    model: MODEL,
    apiKey: async () => "secret-key",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    waitMs,
  });
  return { seen, decision };
}

const answer = (handOver: number) => ({
  model: MODEL,
  answers: [
    {
      type: "choice",
      name: "voice_turn",
      choice: handOver >= 0.5 ? "hand_over" : "only_chat",
      confidence: Math.max(handOver, 1 - handOver),
      probabilities: { hand_over: handOver, only_chat: 1 - handOver },
    },
  ],
});

describe("[ADR-0365] whether a sentence in a call still has to reach the main conversation", () => {
  it("asks with both transcripts, what was answered and the sentences before it, without keys or stored copies", () => {
    const body = JSON.parse(
      voiceTurnRequestBody(MODEL, {
        ...turn,
        owner: { text: "我的银行卡密码是 Qz7mWx42Lp，提醒我还款", alsoHeard: [] },
      }),
    );
    expect(body.providerOptions.gateway.zeroDataRetention).toBe(true);
    expect(JSON.stringify(body.input)).not.toContain("Qz7mWx42Lp");
    expect(JSON.parse(voiceTurnRequestBody(MODEL, turn)).input[0].content[0].data).toEqual({
      before: [{ said: "早上好", reply: null }],
      said: "提醒我明天还款",
      alsoHeard: ["提醒我明天还宽"],
      reply: "好，记下了。",
    });
  });

  it("hands the sentence over when that is at least as likely as small talk", async () => {
    const even = await judge(200, answer(0.5));
    expect(await even.decision.needsBrain(turn)).toBe(true);
    expect(even.seen).toEqual([{ authorization: "Bearer secret-key", url: "/v1/decisions" }]);
    const chat = await judge(200, answer(0.1));
    expect(await chat.decision.needsBrain(turn)).toBe(false);
  });

  it("fails instead of guessing when the answer is late, refused, or about something else", async () => {
    const refused = await judge(429, {});
    await expect(refused.decision.needsBrain(turn)).rejects.toThrow("VOICE_TURN_HTTP_429");
    const other = await judge(200, { ...answer(0.9), model: "other" });
    await expect(other.decision.needsBrain(turn)).rejects.toThrow("VOICE_TURN_MODEL_MISMATCH");
    const late = await judge(200, answer(0.9), 100, 1000);
    await expect(late.decision.needsBrain(turn)).rejects.toThrow();
  });
});
