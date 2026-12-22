import { lstat } from "node:fs/promises";
import {
  prepareUnixSocketPath,
  removeUnixSocketFile,
  sealUnixSocket,
} from "@himawari-agent/platform-node";
import type { FastifyInstance } from "fastify";

export type HttpListenTarget =
  | { readonly path: string }
  | { readonly host?: string | undefined; readonly port?: number | undefined };

export interface HttpListener {
  listen(): Promise<string>;
  close(): Promise<void>;
}

export function httpListener(app: FastifyInstance, target: HttpListenTarget): HttpListener {
  let identity: Awaited<ReturnType<typeof sealUnixSocket>> | undefined;
  return {
    async listen() {
      if (!("path" in target))
        return app.listen({
          ...(target.host === undefined ? {} : { host: target.host }),
          ...(target.port === undefined ? {} : { port: target.port }),
        });
      await prepareUnixSocketPath(target.path, { adoptExistingDirectory: false });
      await app.listen({ path: target.path });
      try {
        identity = await sealUnixSocket(target.path);
      } catch (error) {
        await app.close().catch(() => undefined);
        await removeUnixSocketFile(target.path).catch(() => undefined);
        throw error;
      }
      return target.path;
    },
    async close() {
      try {
        await app.close();
      } finally {
        const sealed = identity;
        identity = undefined;
        if ("path" in target && sealed) {
          const current = await lstat(target.path).catch(() => undefined);
          if (current && current.dev === sealed.dev && current.ino === sealed.ino)
            await removeUnixSocketFile(target.path);
        }
      }
    },
  };
}
