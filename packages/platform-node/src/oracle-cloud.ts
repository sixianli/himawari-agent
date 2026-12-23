import { Buffer } from "node:buffer";
import {
  createHash,
  createSign,
  generateKeyPair,
  type KeyObject,
  X509Certificate,
} from "node:crypto";
import { promisify } from "node:util";

type Fetch = typeof globalThis.fetch;

const METADATA_URL = "http://169.254.169.254/opc/v2/";
const METADATA_TIMEOUT_MS = 10_000;
const TOKEN_SPARE_MS = 60_000;
const TENANCY = /(?:opc-tenant|opc-identity):([\w.-]+)/u;

export interface OracleCloudRequest {
  readonly service: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

export interface OracleCloud {
  readonly tenancy: string;
  request(input: OracleCloudRequest): Promise<Response>;
}

export class OracleCloudUnavailable extends Error {
  readonly code = "ORACLE_CLOUD_UNAVAILABLE";

  constructor(cause: unknown) {
    super("ORACLE_CLOUD_UNAVAILABLE", { cause });
    this.name = "OracleCloudUnavailable";
  }
}

interface Session {
  readonly token: string;
  readonly key: KeyObject;
  readonly expiresAt: number;
}

function signedHeaders(input: {
  readonly url: URL;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  readonly keyId: string;
  readonly key: KeyObject | string;
}): Headers {
  const headers = new Headers(input.headers);
  headers.set("date", new Date().toUTCString());
  const signed: [string, string][] = [
    ["date", headers.get("date") ?? ""],
    ["(request-target)", `${input.method.toLowerCase()} ${input.url.pathname}${input.url.search}`],
    ["host", input.url.host],
  ];
  if (input.body !== undefined) {
    headers.set("x-content-sha256", createHash("sha256").update(input.body).digest("base64"));
    signed.push(
      ["content-length", String(Buffer.byteLength(input.body))],
      ["content-type", headers.get("content-type") ?? ""],
      ["x-content-sha256", headers.get("x-content-sha256") ?? ""],
    );
  }
  const signature = createSign("RSA-SHA256")
    .update(signed.map(([name, value]) => `${name}: ${value}`).join("\n"))
    .sign(input.key, "base64");
  headers.set(
    "authorization",
    `Signature version="1",headers="${signed.map(([name]) => name).join(" ")}",keyId="${input.keyId}",algorithm="rsa-sha256",signature="${signature}"`,
  );
  return headers;
}

function withoutArmor(pem: string): string {
  return pem.replace(/-----[^-]+-----/gu, "").replace(/\s/gu, "");
}

function tokenExpiry(token: string): number {
  const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as {
    readonly exp?: unknown;
  };
  if (typeof claims.exp !== "number") throw new Error("ORACLE_TOKEN_INVALID");
  return claims.exp * 1_000;
}

export async function connectOracleCloud(
  options: {
    readonly metadataUrl?: string;
    readonly federationUrl?: string;
    readonly fetch?: Fetch;
    readonly now?: () => number;
  } = {},
): Promise<OracleCloud> {
  const send = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const metadata = async (name: string) => {
    const answer = await send(new URL(name, options.metadataUrl ?? METADATA_URL), {
      headers: { authorization: "Bearer Oracle" },
      redirect: "error",
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
    if (!answer.ok) throw new Error(`ORACLE_METADATA_${answer.status}`);
    return answer.text();
  };
  const openSession = async (federationUrl: string, tenancy: string): Promise<Session> => {
    const [certificate, machineKey, intermediate, pair] = await Promise.all([
      metadata("identity/cert.pem"),
      metadata("identity/key.pem"),
      metadata("identity/intermediate.pem"),
      promisify(generateKeyPair)("rsa", { modulusLength: 2048 }),
    ]);
    const body = JSON.stringify({
      certificate: withoutArmor(certificate),
      publicKey: withoutArmor(pair.publicKey.export({ type: "spki", format: "pem" }).toString()),
      intermediateCertificates: [withoutArmor(intermediate)],
      purpose: "DEFAULT",
      fingerprintAlgorithm: "SHA256",
    });
    const url = new URL("/v1/x509", federationUrl);
    const fingerprint = new X509Certificate(certificate).fingerprint256.toLowerCase();
    const answer = await send(url, {
      method: "POST",
      headers: signedHeaders({
        url,
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keyId: `${tenancy}/fed-x509-sha256/${fingerprint}`,
        key: machineKey,
      }),
      body,
      redirect: "error",
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
    if (!answer.ok) throw new Error(`ORACLE_FEDERATION_${answer.status}`);
    const { token } = (await answer.json()) as { readonly token?: unknown };
    if (typeof token !== "string") throw new Error("ORACLE_TOKEN_INVALID");
    return { token, key: pair.privateKey, expiresAt: tokenExpiry(token) };
  };
  try {
    const region = JSON.parse(await metadata("instance/regionInfo")) as Record<string, unknown>;
    const name = region["regionIdentifier"];
    const domain = region["realmDomainComponent"];
    if (typeof name !== "string" || typeof domain !== "string")
      throw new Error("ORACLE_METADATA_REGION_INVALID");
    const machine = new X509Certificate(await metadata("identity/cert.pem"));
    const tenancy = TENANCY.exec(machine.subject)?.[1];
    if (!tenancy) throw new Error("ORACLE_METADATA_TENANCY_INVALID");
    const federationUrl = options.federationUrl ?? `https://auth.${name}.${domain}`;
    let session: Session | undefined;
    const signedIn = async (fresh: boolean) => {
      if (fresh || !session || session.expiresAt - TOKEN_SPARE_MS <= now()) {
        try {
          session = await openSession(federationUrl, tenancy);
        } catch (error) {
          throw new OracleCloudUnavailable(error);
        }
      }
      return session;
    };
    const attempt = async (input: OracleCloudRequest, fresh: boolean) => {
      const { token, key } = await signedIn(fresh);
      const url = new URL(`https://${input.service}.${name}.oci.${domain}${input.path}`);
      return send(url, {
        method: input.method,
        headers: signedHeaders({
          url,
          method: input.method,
          headers: input.headers ?? {},
          body: input.body,
          keyId: `ST$${token}`,
          key,
        }),
        redirect: "error",
        signal: input.signal,
        ...(input.body === undefined ? {} : { body: input.body }),
      });
    };
    return {
      tenancy,
      async request(input) {
        const answer = await attempt(input, false);
        if (answer.status !== 401) return answer;
        await answer.body?.cancel();
        return attempt(input, true);
      },
    };
  } catch (error) {
    throw new OracleCloudUnavailable(error);
  }
}
