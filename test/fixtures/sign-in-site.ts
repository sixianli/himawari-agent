import { spawnSync } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";

export const SIGN_IN_SITE_HOST = "sign-in.himawari.test";
export const SIGN_IN_SITE = `https://${SIGN_IN_SITE_HOST}`;

const SESSION = "himawari_test_session";
const REMEMBERED = "himawari_test_remembered";

export interface SignInSite {
  readonly origin: string;
  readonly host: string;
  readonly login: { readonly username: string; readonly password: string };
  readonly trustedSpki: string;
  readonly certificate: Awaited<ReturnType<typeof siteCertificate>>;
  readonly proxy: string;
  readonly tunnel: (request: IncomingMessage, client: Duplex, head: Buffer) => void;
  readonly signIns: () => number;
  readonly close: () => Promise<void>;
}

function openssl(args: readonly string[]) {
  const result = spawnSync("openssl", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`SIGN_IN_SITE_OPENSSL ${result.stderr}`);
}

export async function siteCertificate(
  host: string,
): Promise<{ key: string; cert: string; spki: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-sign-in-site-"));
  try {
    const key = path.join(directory, "key.pem");
    const cert = path.join(directory, "cert.pem");
    openssl([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "2",
      "-subj",
      `/CN=${host}`,
      "-addext",
      `subjectAltName=DNS:${host}`,
    ]);
    const pem = await readFile(cert, "utf8");
    const spki = createHash("sha256")
      .update(new X509Certificate(pem).publicKey.export({ type: "spki", format: "der" }))
      .digest("base64");
    return { key: await readFile(key, "utf8"), cert: pem, spki };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function behindProxy(site: HttpsServer, host: string) {
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const siteAddress = site.address();
  const sitePort = typeof siteAddress === "object" && siteAddress ? siteAddress.port : 0;
  const proxy: Server = createHttpServer((_request, response) => {
    response.writeHead(403).end();
  });
  const tunnel: SignInSite["tunnel"] = (request: IncomingMessage, client: Duplex, head: Buffer) => {
    if (request.url !== `${host}:443`) {
      client.on("error", () => client.destroy());
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(sitePort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  };
  proxy.on("connect", tunnel);
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyAddress = proxy.address();
  return {
    proxy: `http://127.0.0.1:${typeof proxyAddress === "object" && proxyAddress ? proxyAddress.port : 0}`,
    tunnel,
    close: async () => {
      site.closeAllConnections();
      proxy.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => site.close(() => resolve())),
        new Promise<void>((resolve) => proxy.close(() => resolve())),
      ]);
    },
  };
}

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body>${body}</body></html>`;
}

function signedIn(request: IncomingMessage, sessions: ReadonlySet<string>): boolean {
  const cookies = request.headers.cookie ?? "";
  return cookies
    .split(";")
    .map((entry) => entry.trim())
    .some(
      (entry) => entry.startsWith(`${SESSION}=`) && sessions.has(entry.slice(SESSION.length + 1)),
    );
}

export async function form(request: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export async function startSignInSite(): Promise<SignInSite> {
  const { key, cert, spki } = await siteCertificate(SIGN_IN_SITE_HOST);
  const login = {
    username: `owner${randomBytes(3).toString("hex")}`,
    password: `Pass-${randomBytes(6).toString("hex")}!`,
  };
  const sessions = new Set<string>();
  let count = 0;
  const site = createHttpsServer({ key, cert }, (request, response) => {
    const route = `${request.method} ${new URL(request.url ?? "/", SIGN_IN_SITE).pathname}`;
    const go = (to: string, headers: Record<string, string> = {}) => {
      response.writeHead(303, { location: `${SIGN_IN_SITE}${to}`, ...headers });
      response.end();
    };
    const show = (html: string) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
    };
    if (route === "GET /login")
      return show(
        page(
          "Login Page",
          `<h2>Login Page</h2><p>Enter ${login.username} for the username and ${login.password} for the password.</p><form method="post" action="/authenticate"><label for="username">Username</label><input type="text" id="username" name="username"><label for="password">Password</label><input type="password" id="password" name="password"><button type="submit">Login</button></form><p id="remembered"></p><script>document.getElementById("remembered").textContent = "Remembered on this browser: " + (localStorage.getItem("${REMEMBERED}") ? "yes" : "no");</script>`,
        ),
      );
    if (route === "POST /authenticate") {
      form(request)
        .then((fields) => {
          if (
            fields.get("username") !== login.username ||
            fields.get("password") !== login.password
          )
            return go("/login");
          const session = randomBytes(16).toString("hex");
          sessions.add(session);
          count += 1;
          go("/secure", {
            "set-cookie": `${SESSION}=${session}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600`,
          });
        })
        .catch(() => response.destroy());
      return;
    }
    if (route === "GET /secure")
      return signedIn(request, sessions)
        ? show(
            page(
              "Secure Area",
              `<h2>Secure Area</h2><p>You logged into a secure area!</p><a href="/logout">Logout</a><script>localStorage.setItem("${REMEMBERED}", "1");</script>`,
            ),
          )
        : go("/login");
    if (route === "GET /logout")
      return go("/login", { "set-cookie": `${SESSION}=; Path=/; Max-Age=0` });
    if (route === "GET /") return go("/login");
    response.writeHead(404).end();
  });
  const { proxy, tunnel, close } = await behindProxy(site, SIGN_IN_SITE_HOST);
  return {
    origin: SIGN_IN_SITE,
    host: SIGN_IN_SITE_HOST,
    login,
    trustedSpki: spki,
    certificate: { key, cert, spki },
    proxy,
    tunnel,
    signIns: () => count,
    close,
  };
}
