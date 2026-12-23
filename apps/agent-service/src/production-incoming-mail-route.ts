import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { OwnMailAcceptance, ProductionOwnMailbox } from "./production-own-mailbox.js";

export const INCOMING_MAIL_PATH = "/api/mail/v1/incoming";
const INCOMING_MAIL_BODY_LIMIT = 26 * 1024 * 1024;
const RECIPIENT_HEADER = "x-himawari-mail-to";
const KEPT: readonly OwnMailAcceptance[] = ["stored", "duplicate"];

export interface IncomingMailRouteOptions {
  readonly tokenSha256: string;
  readonly mailbox: Pick<ProductionOwnMailbox, "accept">;
  readonly onFailure: (error: unknown) => void;
}

function recipient(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function registerIncomingMailRoute(
  app: FastifyInstance,
  options: IncomingMailRouteOptions,
): void {
  const expected = Buffer.from(options.tokenSha256, "hex");
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      "message/rfc822",
      { parseAs: "buffer", bodyLimit: INCOMING_MAIL_BODY_LIMIT },
      (_request, body, done) => done(null, body),
    );
    scope.addHook("onRequest", async (request, reply) => {
      const [scheme, token] = (request.headers.authorization ?? "").split(" ");
      const given = createHash("sha256")
        .update(token ?? "")
        .digest();
      if (scheme !== "Bearer" || !token || !timingSafeEqual(given, expected))
        return reply.code(401).header("cache-control", "no-store").send();
    });
    scope.setErrorHandler((error, _request, reply) => {
      const status =
        typeof error === "object" && error !== null && "statusCode" in error
          ? Number(error.statusCode)
          : 500;
      if (status >= 500) options.onFailure(error);
      return reply.code(status).header("cache-control", "no-store").send();
    });
    scope.post(
      INCOMING_MAIL_PATH,
      { logLevel: "silent", bodyLimit: INCOMING_MAIL_BODY_LIMIT },
      async (request, reply) => {
        const to = recipient(request.headers[RECIPIENT_HEADER]);
        if (to === undefined || !Buffer.isBuffer(request.body))
          return reply.code(400).header("cache-control", "no-store").send();
        const { kind } = await options.mailbox.accept({ to, raw: request.body });
        return reply
          .code(KEPT.includes(kind) ? 202 : 422)
          .header("cache-control", "no-store")
          .send();
      },
    );
  });
}
