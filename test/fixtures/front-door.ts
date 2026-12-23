import { request as requestHttp } from "node:http";
import { createServer, type Server } from "node:https";
import { connect } from "node:net";

export function frontDoor(input: {
  readonly cert: Buffer | string;
  readonly key: Buffer | string;
  readonly appPort: () => number;
}): Server {
  const front = createServer({ cert: input.cert, key: input.key }, (request, response) => {
    const upstream = requestHttp(
      {
        host: "127.0.0.1",
        port: input.appPort(),
        method: request.method,
        path: request.url,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.on("close", () => {
          if (!answer.complete) response.destroy();
        });
        answer.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  });
  front.on("upgrade", (request, client, head) => {
    const upstream = connect(input.appPort(), "127.0.0.1", () => {
      const headers: string[] = [];
      for (let index = 0; index < request.rawHeaders.length; index += 2)
        headers.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      upstream.write(
        `${request.method} ${request.url} HTTP/${request.httpVersion}\r\n${headers.join("\r\n")}\r\n\r\n`,
      );
      upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  return front;
}
