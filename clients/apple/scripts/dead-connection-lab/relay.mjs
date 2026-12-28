import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import http from "node:http";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const tls = { key: readFileSync("key.pem"), cert: readFileSync("cert.pem") };
const answer = (request, response) => {
  if (request.url.startsWith("/ping")) return response.end("ok");
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(": connected\n\n");
  const beat = setInterval(() => response.write("event: beat\n\n"), 15000);
  response.on("close", () => clearInterval(beat));
};
http2.createSecureServer({ ...tls }, answer).listen(9443, "127.0.0.1");
https.createServer(tls, answer).listen(9444, "127.0.0.1");
const rules = [];
const relays = new Map();
for (let port = 9101; port <= 9120; port += 1) {
  const pairs = new Set();
  relays.set(port, pairs);
  net
    .createServer((client) => {
      const server = net.connect(port <= 9110 ? 9443 : 9444, "127.0.0.1");
      const pair = { client, server, port: client.remotePort };
      pairs.add(pair);
      client.pipe(server);
      server.pipe(client);
      for (const side of [client, server]) side.on("error", () => {});
      client.on("close", () => {
        pairs.delete(pair);
        server.destroy();
      });
      server.on("close", () => {
        if (!pair.frozen) client.destroy();
      });
    })
    .listen(port, "127.0.0.1");
}
http
  .createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    const port = Number(url.searchParams.get("port"));
    const pairs = [...relays.get(port)];
    if (url.pathname === "/freeze") {
      for (const pair of pairs) {
        pair.frozen = true;
        pair.client.unpipe();
        pair.server.unpipe();
        pair.client.on("data", () => {});
        pair.server.on("data", () => {});
      }
    }
    if (url.pathname === "/drop") {
      for (const pair of pairs) {
        rules.push(`block drop quick proto tcp from any port = ${pair.port} to any port = ${port}`);
        rules.push(`block drop quick proto tcp from any port = ${port} to any port = ${pair.port}`);
      }
      execFileSync("sudo", ["pfctl", "-f", "-"], {
        input: `${rules.join("\n")}\n`,
        stdio: ["pipe", "inherit", "inherit"],
      });
      try {
        execFileSync("sudo", ["pfctl", "-e"], { stdio: "ignore" });
      } catch {}
    }
    response.end(JSON.stringify({ connections: pairs.length }));
  })
  .listen(9000, "127.0.0.1");
