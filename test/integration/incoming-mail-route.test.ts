import { createHash } from "node:crypto";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerIncomingMailRoute } from "../../apps/agent-service/src/production-incoming-mail-route.ts";
import type { OwnMailAcceptance } from "../../apps/agent-service/src/production-own-mailbox.ts";
import worker from "../../scripts/mail/incoming-mail-worker.mjs";

const TOKEN = "deliver-only-token-for-tests";
const RAW = "From: shop@salon.example\r\nSubject: 予約\r\n\r\nこんにちは";
const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function server(answer: OwnMailAcceptance | Error = "stored") {
  const accepted: { to: string; raw: string }[] = [];
  const failures: unknown[] = [];
  const app = Fastify();
  registerIncomingMailRoute(app, {
    tokenSha256: createHash("sha256").update(TOKEN).digest("hex"),
    mailbox: {
      async accept({ to, raw }) {
        accepted.push({ to, raw: new TextDecoder().decode(raw) });
        if (answer instanceof Error) throw answer;
        return { kind: answer };
      },
    },
    onFailure: (error) => failures.push(error),
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  closers.push(() => app.close());
  return { url: `${origin}/api/mail/v1/incoming`, accepted, failures };
}

function delivery(url: string, token = TOKEN) {
  const rejected: string[] = [];
  const message = {
    to: "Himawari@mail.example",
    raw: new Blob([RAW]).stream(),
    setReject: (reason: string) => rejected.push(reason),
  };
  return {
    rejected,
    run: () => worker.email(message, { INCOMING_URL: url, INCOMING_TOKEN: token }),
  };
}

describe("a mail on its way from Cloudflare to Himawari's own server", () => {
  it("[ADR-0382] arrives whole, with the address it was sent to", async () => {
    const { url, accepted } = await server();
    const { run, rejected } = delivery(url);
    await run();
    expect(accepted).toEqual([{ to: "Himawari@mail.example", raw: RAW }]);
    expect(rejected).toEqual([]);
  });

  it("[ADR-0382] a mail that came before is taken as delivered", async () => {
    const { url } = await server("duplicate");
    const { run, rejected } = delivery(url);
    await run();
    expect(rejected).toEqual([]);
  });

  it.each(["unknown_address", "closed", "paused", "unreadable"] as const)(
    "[ADR-0382] REVERSE: %s sends the mail back for good, without saying why",
    async (answer) => {
      const { url } = await server(answer);
      const { run, rejected } = delivery(url);
      await run();
      expect(rejected).toEqual(["Address not found"]);
    },
  );

  it("[ADR-0382] when the server cannot keep it, the sender is left to try again", async () => {
    const { url, failures } = await server(new Error("disk full"));
    const { run, rejected } = delivery(url);
    await expect(run()).rejects.toThrow("HIMAWARI_INCOMING_MAIL_500");
    expect(rejected).toEqual([]);
    expect(failures).toHaveLength(1);
  });

  it("[ADR-0382] when the server is down, the sender is left to try again", async () => {
    const { run, rejected } = delivery("http://127.0.0.1:1/api/mail/v1/incoming");
    await expect(run()).rejects.toThrow();
    expect(rejected).toEqual([]);
  });

  it("[ADR-0382] REVERSE: without the right token nothing gets in", async () => {
    const { url, accepted } = await server();
    await expect(delivery(url, "wrong").run()).rejects.toThrow("HIMAWARI_INCOMING_MAIL_401");
    const bare = await fetch(url, {
      method: "POST",
      headers: { "content-type": "message/rfc822" },
      body: RAW,
    });
    expect(bare.status).toBe(401);
    expect(accepted).toEqual([]);
  });

  it("[ADR-0382] REVERSE: refuses anything that is not a mail to somebody", async () => {
    const { url, accepted } = await server();
    const post = (headers: Record<string, string>) =>
      fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, ...headers },
        body: RAW,
      }).then(({ status }) => status);
    expect(await post({ "content-type": "message/rfc822" })).toBe(400);
    expect(
      await post({ "content-type": "text/plain", "x-himawari-mail-to": "himawari%40mail.example" }),
    ).toBe(415);
    expect(accepted).toEqual([]);
  });
});
