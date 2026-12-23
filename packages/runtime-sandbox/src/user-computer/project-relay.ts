import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import {
  encodeProjectLine,
  PROJECT_LINE_HEADER,
  PROJECT_RELAY_HOST,
  type ProjectLine,
} from "./project-line.ts";
import type { EgressRelay } from "./reviewed-egress.ts";

const RETRY_AFTER_SECONDS = 2;
const NOT_FORWARDED = new Set([
  "connection",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  PROJECT_LINE_HEADER,
]);

function forwardedHeaders(incoming: IncomingMessage["headers"], line: ProjectLine) {
  return {
    ...Object.fromEntries(Object.entries(incoming).filter(([name]) => !NOT_FORWARDED.has(name))),
    host: PROJECT_RELAY_HOST,
    connection: "keep-alive",
    [PROJECT_LINE_HEADER]: encodeProjectLine(line),
  };
}

export function projectRelay(input: {
  readonly line: ProjectLine;
  readonly socketPath: string;
  readonly onRequest: () => () => void;
}): EgressRelay {
  return {
    host: PROJECT_RELAY_HOST,
    handle(request: IncomingMessage, response: ServerResponse) {
      const finished = input.onRequest();
      response.once("close", finished);
      const upstream = httpRequest(
        {
          socketPath: input.socketPath,
          method: request.method,
          path: request.url ?? "/",
          headers: forwardedHeaders(request.headers, input.line),
          agent: false,
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.on("error", () => response.destroy());
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        response.writeHead(503, {
          "content-type": "application/json",
          "retry-after": String(RETRY_AFTER_SECONDS),
        });
        response.end(
          JSON.stringify({ type: "error", error: { type: "RELAY_AWAY", message: "稍后重试" } }),
        );
      });
      response.once("close", () => upstream.destroy());
      request.pipe(upstream);
    },
  };
}
