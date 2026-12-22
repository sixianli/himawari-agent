import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { MemoryEvidenceQuestion } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryEvidenceDecision } from "../src/memory-evidence-decision.js";

const MODEL = "typesafe-ai/jev";
const SECRET = "我的银行卡密码是 Qz7mWx42Lp。";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function stub(status: number, body: unknown) {
  const received: string[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      text += chunk;
    });
    request.on("end", () => {
      received.push(text);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const { port } = server.address() as AddressInfo;
  const decision = new MemoryEvidenceDecision({
    model: MODEL,
    apiKey: async () => "secret-key",
    baseUrl: `http://127.0.0.1:${port}`,
  });
  return { received, decision };
}

const answer = (name: string, yes: number, model = MODEL) => ({
  model,
  answers: [
    {
      type: "choice",
      name,
      probabilities: [
        { value: "yes", probability: yes },
        { value: "no", probability: 1 - yes },
      ],
    },
  ],
});

const MEANING: MemoryEvidenceQuestion = {
  asks: "meaning",
  ownerMessage: SECRET,
  saidOn: "2026-12-22",
  quote: SECRET,
  himawariBefore: SECRET,
  memory: SECRET,
};
const STORE_FILE: MemoryEvidenceQuestion = {
  asks: "store_file",
  conversation: [{ from: "user", text: SECRET }],
  fileName: "memories.md",
  passage: SECRET,
};
const PASSAGE: MemoryEvidenceQuestion = {
  asks: "passage",
  fileName: "memories.md",
  fileStart: SECRET,
  passage: SECRET,
  memory: SECRET,
};

const ask = (decision: MemoryEvidenceDecision, question: MemoryEvidenceQuestion) =>
  decision.yesPermille(question, new AbortController().signal);

describe("[ADR-0378] memory evidence decision", () => {
  it.each([
    ["memory_meaning", MEANING],
    ["memory_store_file", STORE_FILE],
    ["memory_passage", PASSAGE],
  ])(
    "asks %s, masks every secret first and reads how sure the answer is",
    async (name, question) => {
      const { received, decision } = await stub(200, answer(name, 0.94));
      expect(await ask(decision, question)).toBe(940);
      expect(received).toHaveLength(1);
      expect(received[0]).not.toContain("Qz7mWx42Lp");
      expect(received[0]).toContain("我的银行卡密码是");
    },
  );

  it.each([
    ["MEMORY_EVIDENCE_HTTP_429", 429, {}],
    ["MEMORY_EVIDENCE_MODEL_MISMATCH", 200, answer("memory_meaning", 0.99, "other")],
    ["MEMORY_EVIDENCE_ANSWER_INVALID", 200, answer("memory_passage", 0.99)],
  ])("fails with %s instead of guessing", async (code, status, body) => {
    const { decision } = await stub(status, body);
    await expect(ask(decision, MEANING)).rejects.toThrow(code);
  });
});
