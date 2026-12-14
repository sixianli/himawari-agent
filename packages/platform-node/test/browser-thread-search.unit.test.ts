import { describe, expect, it } from "vitest";
import { ScopedThreadSearchTokenizer } from "../src/browser-thread-search.js";

function tokenizer() {
  return new ScopedThreadSearchTokenizer({
    keys: {
      async resolve() {
        return new TextEncoder().encode("0123456789abcdef0123456789abcdef");
      },
    },
    projectionVersion: "thread-search-v1",
  });
}

describe("browser Thread search boundary", () => {
  it("normalizes deterministic tokens while cryptographically separating Agent scopes", async () => {
    const service = tokenizer();
    const first = await service.tokenize({
      ownerId: "owner-01",
      agentId: "agent-01",
      text: "Ｈｉｍａｗａｒｉ  对话",
    });
    const normalized = await service.tokenize({
      ownerId: "owner-01",
      agentId: "agent-01",
      text: "himawari 对话",
    });
    const otherAgent = await service.tokenize({
      ownerId: "owner-01",
      agentId: "agent-02",
      text: "himawari 对话",
    });

    expect(first).toEqual(normalized);
    expect(otherAgent).not.toEqual(first);
    expect(first.length).toBeGreaterThan(1);
    expect(JSON.stringify(first)).not.toContain("himawari");
    expect(JSON.stringify(first)).not.toContain("对话");
  });

  it("indexes the full body and matches CJK phrases inside sentences", async () => {
    const service = tokenizer();
    const scope = { ownerId: "owner-01", agentId: "agent-01" };
    const indexed = await service.tokenizeDocument({
      ...scope,
      text: `${"资料 ".repeat(1000)}验收项目是海风花园，结束。`,
    });
    const query = await service.tokenize({ ...scope, text: "海风花园" });
    expect(query.every((token) => indexed.includes(token))).toBe(true);
    expect(await service.tokenizeDocument({ ...scope, text: "!!!" })).toHaveLength(1);
  });

  it("rejects empty, oversized, and weak-key queries", async () => {
    await expect(
      tokenizer().tokenize({ ownerId: "owner-01", agentId: "agent-01", text: "  " }),
    ).rejects.toThrow("THREAD_SEARCH_QUERY_INVALID");
    await expect(
      tokenizer().tokenize({ ownerId: "owner-01", agentId: "agent-01", text: "x".repeat(2_049) }),
    ).rejects.toThrow("THREAD_SEARCH_QUERY_INVALID");
    const weak = new ScopedThreadSearchTokenizer({
      keys: {
        async resolve() {
          return new Uint8Array(16);
        },
      },
      projectionVersion: "thread-search-v1",
    });
    await expect(
      weak.tokenize({ ownerId: "owner-01", agentId: "agent-01", text: "query" }),
    ).rejects.toThrow("THREAD_SEARCH_KEY_INVALID");
  });
});
