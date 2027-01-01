import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { type Readable, Transform } from "node:stream";
import type { HealthFallbackStatus } from "@himawari-agent/application";
import type { FastifyReply, FastifyRequest } from "fastify";
import { pipeline } from "stream/promises";
import {
  type AuthenticatedDeviceRequest,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "../paired-device-service.js";
import type { AuthorizedUpload } from "../perception-service.js";
import type { DeviceRoutes } from "./context.js";
import { DEVICE_API_PREFIX, header, rawQuery } from "./ports.js";
import type { DeviceUploads } from "./requests.js";
import { DEVICE_UPLOAD_GRANT_HEADER } from "./support.js";

export interface SensesRoutesNeeds {
  readonly uploads: DeviceUploads;
}

export function registerSensesRoutes(api: DeviceRoutes, { uploads }: SensesRoutesNeeds) {
  const { options, scope, device, authenticate, json, only, perception } = api;
  const receiveUpload = async (
    request: FastifyRequest,
    reply: FastifyReply,
    upload: {
      readonly authorized: AuthorizedUpload;
      readonly device: AuthenticatedDeviceRequest;
    },
  ) => {
    const service = perception();
    const source = request.body as Readable;
    if (upload.authorized.replay !== null) {
      source.resume();
      return options.sendJson(reply, 200, upload.authorized.replay);
    }
    const encoding = header(request, "content-encoding")?.trim().toLowerCase();
    if (encoding !== undefined && encoding !== "gzip" && encoding !== "identity")
      options.rejectBody(415);
    const file = service.temporaryUploadPath();
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      await pipeline(
        source,
        new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            bytes += chunk.length;
            hash.update(chunk);
            callback(null, chunk);
          },
        }),
        createWriteStream(file, { flags: "wx", mode: 0o600 }),
      );
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
    const result = await service.consumeUpload({
      scope: scope(upload.device.authentication),
      authentication: upload.device.authentication,
      grant: upload.authorized.grant,
      upload: { file, bytes, sha256: hash.digest("hex"), gzip: encoding === "gzip" },
    });
    return options.sendJson(reply, 200, result);
  };

  device.post("/uploads/begin", async (request, reply) => {
    const authenticated = await authenticate(request);
    const granted = await perception().beginUpload({
      scope: scope(authenticated.authentication),
      deviceId: authenticated.device.id,
      body: json(request),
    });
    return options.sendJson(reply, 201, {
      grant: granted.grant,
      expiresAt: granted.expiresAt,
      path: `${DEVICE_API_PREFIX}/${granted.path}`,
      header: DEVICE_UPLOAD_GRANT_HEADER,
    });
  });

  device.post("/perception", async (request, reply) => {
    const upload = uploads.get(request);
    if (upload) return receiveUpload(request, reply, upload);
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["records"]);
    return options.sendJson(
      reply,
      200,
      await perception().ingest({
        scope: scope(authenticated.authentication),
        authentication: authenticated.authentication,
        deviceId: authenticated.device.id,
        records: body["records"],
      }),
    );
  });

  device.post("/perception/media", async (request, reply) => {
    const upload = uploads.get(request);
    if (!upload) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_INVALID, 401);
    return receiveUpload(request, reply, upload);
  });

  device.post("/track", async (request, reply) => {
    const upload = uploads.get(request);
    if (upload) return receiveUpload(request, reply, upload);
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["points"]);
    return options.sendJson(
      reply,
      200,
      await perception().track({
        scope: scope(authenticated.authentication),
        deviceId: authenticated.device.id,
        points: body["points"],
      }),
    );
  });

  device.post("/mirror", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      await perception().syncMirror({
        scope: scope(authenticated.authentication),
        deviceId: authenticated.device.id,
        body: json(request),
      }),
    );
  });

  const healthFallbackView = (status: HealthFallbackStatus) => ({
    switchedOn: status.switchedOn,
    asOf: status.asOfMs === null ? null : new Date(status.asOfMs).toISOString(),
  });

  device.post("/health/fallback", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      healthFallbackView(
        await perception().saveHealthFallback({
          scope: scope(authenticated.authentication),
          body: json(request),
        }),
      ),
    );
  });

  device.post("/health/fallback/delete", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    return options.sendJson(
      reply,
      200,
      await perception().deleteHealthFallback(scope(authenticated.authentication)),
    );
  });

  device.get("/usage", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      await perception().usage(scope(authenticated.authentication)),
    );
  });

  device.get("/perception/deletions", async (request, reply) => {
    const authenticated = await authenticate(request);
    const query = new URLSearchParams(rawQuery(request));
    const after = query.get("after") ?? "0";
    if (
      [...query.keys()].some((name) => name !== "after") ||
      query.getAll("after").length > 1 ||
      !/^\d{1,15}$/u.test(after)
    )
      return options.rejectBody(400);
    const feed = await perception().deletionFeed(
      scope(authenticated.authentication),
      Number(after),
    );
    const last = feed.scopes.at(-1)?.revision;
    return options.sendJson(reply, 200, {
      revision: last ?? feed.revision,
      latest: feed.revision,
      scopes: feed.scopes.map((entry) => ({
        revision: entry.revision,
        kind: entry.kind,
        deviceId: entry.deviceId,
        day: entry.day,
        types: entry.types,
        recordIds: entry.recordIds,
        includesTrack: entry.track,
        through: new Date(entry.boundMs).toISOString(),
      })),
    });
  });
}
