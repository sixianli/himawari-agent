import { spawnSync } from "node:child_process";
import { constants, createHash, createPublicKey, createVerify } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { connectOracleCloud } from "@himawari-agent/platform-node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TENANCY = "ocid1.tenancy.oc1..example";
const signal = AbortSignal.timeout(60_000);

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

function publicKeyFrom(text: string) {
  return createPublicKey(
    `-----BEGIN PUBLIC KEY-----\n${text.replace(/\s/gu, "").replace(/(.{64})/gu, "$1\n")}\n-----END PUBLIC KEY-----\n`,
  );
}

function signatureHolds(seen: Seen, key: ReturnType<typeof createPublicKey>): boolean {
  const fields = Object.fromEntries(
    [...(seen.headers.get("authorization") ?? "").matchAll(/(\w+)="([^"]*)"/gu)].map((match) => [
      match[1],
      match[2],
    ]),
  );
  const url = new URL(seen.url);
  const signed = (fields["headers"] ?? "")
    .split(" ")
    .map((name: string) =>
      name === "(request-target)"
        ? `(request-target): ${seen.method.toLowerCase()} ${url.pathname}${url.search}`
        : `${name}: ${
            name === "host"
              ? url.host
              : name === "content-length"
                ? Buffer.byteLength(seen.body)
                : seen.headers.get(name)
          }`,
    )
    .join("\n");
  return createVerify("RSA-SHA256")
    .update(signed)
    .verify({ key, padding: constants.RSA_PKCS1_PADDING }, fields["signature"] ?? "", "base64");
}

describe("calling Oracle as this machine", () => {
  let directory = "";
  let server: Server;
  let base = "";
  let sessionKeys: string[] = [];

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "himawari-oracle-cloud-"));
    const key = path.join(directory, "key.pem");
    const cert = path.join(directory, "cert.pem");
    const made = spawnSync(
      "openssl",
      [
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert],
        ["-days", "2", "-subj", `/OU=opc-tenant:${TENANCY}/CN=machine`],
      ].flat(),
      { encoding: "utf8" },
    );
    expect(made.status, made.stderr).toBe(0);
    const files: Readonly<Record<string, string>> = {
      "/opc/v2/instance/regionInfo": JSON.stringify({
        regionIdentifier: "ap-tokyo-1",
        realmDomainComponent: "oraclecloud.com",
      }),
      "/opc/v2/identity/cert.pem": await readFile(cert, "utf8"),
      "/opc/v2/identity/key.pem": await readFile(key, "utf8"),
      "/opc/v2/identity/intermediate.pem": await readFile(cert, "utf8"),
    };
    server = createServer((request, response) => {
      if (request.url === "/v1/x509" && request.method === "POST") {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const asked = JSON.parse(body) as { publicKey: string };
          const headers = new Headers(
            Object.entries(request.headers).map(([name, value]) => [name, String(value)]),
          );
          const machine = createPublicKey(files["/opc/v2/identity/cert.pem"] ?? "");
          const seen = { url: `${base}${request.url}`, method: "POST", headers, body };
          if (!signatureHolds(seen, machine)) {
            response.statusCode = 401;
            response.end();
            return;
          }
          sessionKeys.push(asked.publicKey);
          const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
          const token = `${part({ alg: "RS256" })}.${part({
            exp: Math.floor(Date.now() / 1000) + 600,
            round: sessionKeys.length,
          })}.c2ln`;
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ token }));
        });
        return;
      }
      const file = files[request.url ?? ""];
      response.statusCode =
        file === undefined ? 404 : request.headers.authorization === "Bearer Oracle" ? 200 : 401;
      response.end(response.statusCode === 200 ? file : "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true });
  });

  function connect(answers: readonly Response[], now = Date.now) {
    sessionKeys = [];
    const seen: Seen[] = [];
    const queue = [...answers];
    const connection = connectOracleCloud({
      metadataUrl: `${base}/opc/v2/`,
      federationUrl: base,
      now,
      fetch: async (input, init) => {
        const url = String(input);
        if (url.startsWith(base)) return fetch(input, init);
        seen.push({
          url,
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body: String(init?.body ?? ""),
        });
        return queue.shift() ?? new Response("", { status: 500 });
      },
    });
    return { connection, seen };
  }

  it("signs a mail with the machine's own short-lived key", async () => {
    const { connection, seen } = connect([Response.json({ envelopeId: "one" })]);
    const cloud = await connection;
    expect(cloud.tenancy).toBe(TENANCY);
    const answer = await cloud.request({
      service: "cell0.submit.email",
      method: "POST",
      path: "/20220926/actions/submitRawEmail",
      headers: { "content-type": "message/rfc822", sender: "himawari@mail.example" },
      body: "Subject: hi\r\n\r\nhello",
      signal,
    });
    expect(await answer.json()).toEqual({ envelopeId: "one" });
    const [sent] = seen;
    if (!sent) throw new Error("nothing was sent");
    expect(sent.url).toBe(
      "https://cell0.submit.email.ap-tokyo-1.oci.oraclecloud.com/20220926/actions/submitRawEmail",
    );
    expect(sent.body).toBe("Subject: hi\r\n\r\nhello");
    expect(sent.headers.get("content-type")).toBe("message/rfc822");
    expect(sent.headers.get("x-content-sha256")).toBe(
      createHash("sha256").update("Subject: hi\r\n\r\nhello").digest("base64"),
    );
    expect(signatureHolds(sent, publicKeyFrom(sessionKeys.at(-1) ?? ""))).toBe(true);
    expect(
      signatureHolds({ ...sent, url: `${sent.url}2` }, publicKeyFrom(sessionKeys.at(-1) ?? "")),
    ).toBe(false);
  });

  it("asks for a new key once when Oracle no longer takes the old one", async () => {
    const { connection, seen } = connect([new Response("", { status: 401 }), Response.json([])]);
    const cloud = await connection;
    const answer = await cloud.request({
      service: "limits",
      method: "GET",
      path: "/20190729/limitValues?serviceName=email-delivery",
      signal,
    });
    expect(answer.status).toBe(200);
    expect(sessionKeys).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(seen[1] && signatureHolds(seen[1], publicKeyFrom(sessionKeys[1] ?? ""))).toBe(true);
  });

  it("asks for a new key before the old one runs out", async () => {
    let now = Date.now();
    const { connection, seen } = connect([Response.json([]), Response.json([])], () => now);
    const cloud = await connection;
    const read = () =>
      cloud.request({ service: "limits", method: "GET", path: "/20190729/limitValues", signal });
    await read();
    now += 9 * 60_000 + 1_000;
    await read();
    expect(seen).toHaveLength(2);
    expect(sessionKeys).toHaveLength(2);
  });

  it("says so when this machine is not on Oracle", async () => {
    await expect(
      connectOracleCloud({ metadataUrl: `${base}/nowhere/`, federationUrl: base }),
    ).rejects.toMatchObject({ code: "ORACLE_CLOUD_UNAVAILABLE" });
  });
});
