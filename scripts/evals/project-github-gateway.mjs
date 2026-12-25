import { createPrivateKey, createVerify, generateKeyPairSync, sign } from "node:crypto";
import { chownSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

const GITHUB = "https://api.github.com";
const FORWARD_WITHIN_MS = 60_000;
const ALGORITHM = "RSA-SHA256";
const base64url = (value) => Buffer.from(value).toString("base64url");

function appToken(appId, key) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iat: now - 60, exp: now + 540, iss: appId };
  const head = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  return `${head}.${base64url(sign(ALGORITHM, Buffer.from(head), key))}`;
}

function signedBy(publicKey, token) {
  const parts = token.split(".");
  return (
    parts.length === 3 &&
    createVerify(ALGORITHM)
      .update(`${parts[0]}.${parts[1]}`)
      .verify(publicKey, Buffer.from(parts[2], "base64url"))
  );
}

export async function openProjectGithubGateway({
  appId,
  key,
  notRepository = "",
  origin = GITHUB,
}) {
  const send = (method, route, authorization, body) =>
    fetch(`${origin}${route}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(FORWARD_WITHIN_MS),
      headers: {
        accept: "application/vnd.github+json",
        authorization,
        "user-agent": "himawari",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body } : {}),
    });
  const asApp = (method, route, body) =>
    send(method, route, `Bearer ${appToken(appId, key)}`, body && JSON.stringify(body));
  const must = async (asked) => {
    const answer = await asked;
    if (!answer.ok) throw new Error(`EXAM_GITHUB_${answer.status}`);
    return answer.json();
  };

  const installations = await must(asApp("GET", "/app/installations?per_page=100"));
  if (installations.length !== 1)
    throw new Error(`EXAM_GITHUB_INSTALLATIONS_${installations.length}`);
  const [{ id }] = installations;
  const { token } = await must(
    asApp("POST", `/app/installations/${id}/access_tokens`, { permissions: { metadata: "read" } }),
  );
  const { repositories } = await must(
    send("GET", "/installation/repositories?per_page=100", `Bearer ${token}`),
  );
  if (repositories.length !== 1) throw new Error(`EXAM_GITHUB_REPOSITORIES_${repositories.length}`);
  const [{ full_name: repository, name, default_branch: defaultBranch }] = repositories;
  if (repository.toLowerCase() === notRepository.toLowerCase())
    throw new Error("EXAM_GITHUB_NOT_A_TEST_REPOSITORY");

  const throwaway = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const hooks = [];
  const appRoutes = new Set(
    [
      "GET /app",
      `GET /repos/${repository}/installation`,
      `POST /app/installations/${id}/access_tokens`,
    ].map((route) => route.toLowerCase()),
  );

  const answerHooks = (method, route, body) => {
    if (method === "GET") return [200, hooks];
    const sent = JSON.parse(body);
    if (method === "POST") {
      const made = { id: hooks.length + 1, ...sent };
      hooks.push(made);
      return [201, made];
    }
    const kept = hooks.find((hook) => route.endsWith(`/${hook.id}`));
    return kept ? [200, Object.assign(kept, sent)] : [404, { message: "Not Found" }];
  };

  const answer = async (method, url, authorization, body) => {
    const route = url.split("?")[0].toLowerCase();
    const refuse = (message) => [403, { message }];
    const known = signedBy(throwaway.publicKey, authorization.replace(/^Bearer /u, ""));
    const asksAsApp = appRoutes.has(`${method} ${route}`.toLowerCase());
    if (known !== asksAsApp) return refuse("The exam does not allow this");
    if (asksAsApp) {
      const asked = body ? JSON.parse(body) : undefined;
      if (
        asked &&
        (asked.repositories?.length !== 1 ||
          asked.repositories[0].toLowerCase() !== name.toLowerCase())
      )
        return refuse("The exam only reaches the test repository");
      const given = await asApp(method, url, asked);
      return [given.status, await given.json()];
    }
    if (route.startsWith(`/repos/${repository}/hooks`.toLowerCase()))
      return answerHooks(method, route, body);
    const given = await send(method, url, authorization, body);
    const said = await given.text();
    return [given.status, said === "" ? undefined : JSON.parse(said)];
  };

  const server = createServer(async (request, response) => {
    try {
      const [status, said] = await answer(
        request.method,
        request.url,
        request.headers.authorization ?? "",
        await text(request),
      );
      response.writeHead(status, { "content-type": "application/json" });
      response.end(said === undefined ? "" : JSON.stringify(said));
    } catch {
      response.writeHead(502, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "EXAM_GITHUB_UNREACHABLE" }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    exam: {
      url: `http://127.0.0.1:${server.address().port}`,
      appId,
      repository,
      defaultBranch,
      privateKey: throwaway.privateKey.export({ type: "pkcs8", format: "pem" }),
    },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? "")).href) {
  const [appId, notRepository, out] = process.argv.slice(2);
  const key = createPrivateKey(await text(process.stdin));
  const { exam } = await openProjectGithubGateway({ appId, key, notRepository });
  writeFileSync(out, JSON.stringify(exam), { mode: 0o600 });
  if (process.env["SUDO_UID"])
    chownSync(out, Number(process.env["SUDO_UID"]), Number(process.env["SUDO_GID"]));
}
