import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { DomainExpiry } from "../src/domain-expiry.js";

const HOUR = 60 * 60 * 1000;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function registry(expiration: { value: string | null }) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    const events =
      expiration.value === null
        ? [{ eventAction: "registration", eventDate: "2026-09-10T04:43:41Z" }]
        : [
            { eventAction: "registration", eventDate: "2026-09-10T04:43:41Z" },
            { eventAction: "expiration", eventDate: expiration.value },
          ];
    response.end(
      request.url === "/rdap/dns.json"
        ? JSON.stringify({
            services: [
              [["com"], ["https://com.example/"]],
              [["win"], ["https://win.example/"]],
            ],
          })
        : JSON.stringify({ events }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const toLocal: typeof fetch = (input, init) => {
    const { hostname, pathname } = new URL(String(input));
    const route = hostname === "win.example" ? `/win${pathname}` : pathname;
    return fetch(`http://127.0.0.1:${port}${route}`, init);
  };
  return { asked, toLocal };
}

describe("when the mailbox's domain runs out", () => {
  it("[ADR-0382] reads the date from the registry of that ending, once a day", async () => {
    const { asked, toLocal } = await registry({ value: "2027-09-10T04:43:41Z" });
    let now = 0;
    const expiry = new DomainExpiry({ domain: "siyi.win", now: () => now, fetch: toLocal });
    expect(await Promise.all([expiry.read(), expiry.read()])).toEqual([
      "2027-09-10T04:43:41.000Z",
      "2027-09-10T04:43:41.000Z",
    ]);
    expect(asked).toEqual(["/rdap/dns.json", "/win/domain/siyi.win"]);
    now = 23 * HOUR;
    await expiry.read();
    expect(asked).toHaveLength(2);
    now = 25 * HOUR;
    await expiry.read();
    expect(asked).toHaveLength(4);
  });

  it("[ADR-0382] REVERSE: says nothing when the registry gives no date, and keeps the last known one later", async () => {
    const expiration: { value: string | null } = { value: null };
    const { toLocal } = await registry(expiration);
    let now = 0;
    const expiry = new DomainExpiry({ domain: "siyi.win", now: () => now, fetch: toLocal });
    expect(await expiry.read()).toBeNull();
    expiration.value = "2027-09-10T04:43:41Z";
    now = 2 * HOUR;
    expect(await expiry.read()).toBe("2027-09-10T04:43:41.000Z");
    expiration.value = null;
    now = 30 * HOUR;
    expect(await expiry.read()).toBe("2027-09-10T04:43:41.000Z");
  });
});
