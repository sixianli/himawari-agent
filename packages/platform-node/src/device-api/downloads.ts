import { createReadStream } from "node:fs";
import { ApplicationPortError, PORT_ERROR_CODES } from "@himawari-agent/application";
import { DATA_EXPORT_ID_PATTERN } from "@himawari-agent/gateway-contracts";
import type { FastifyReply } from "fastify";
import type { DeviceRoutes } from "./context.js";
import { type DeviceDownload, rawQuery } from "./ports.js";

const WHOLE_NUMBER = /^(?:0|[1-9]\d{0,15})$/u;

function dataExportRange(query: URLSearchParams): {
  readonly exportId: string;
  readonly offset: number;
  readonly length: number | null;
} | null {
  const keys = [...query.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => key !== "exportId" && key !== "offset" && key !== "length")
  )
    return null;
  const exportId = query.get("exportId") ?? "";
  const offset = query.get("offset") ?? "0";
  const length = query.get("length");
  if (
    !DATA_EXPORT_ID_PATTERN.test(exportId) ||
    !WHOLE_NUMBER.test(offset) ||
    (length !== null && !WHOLE_NUMBER.test(length))
  )
    return null;
  return { exportId, offset: Number(offset), length: length === null ? null : Number(length) };
}

function downloadDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/gu, "_") || "file";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export function registerDownloadsRoutes(api: DeviceRoutes) {
  const { device, authenticate, options } = api;
  const downloadHeaders = (
    reply: FastifyReply,
    download: Pick<DeviceDownload, "fileName" | "mediaType">,
  ): FastifyReply =>
    reply
      .code(200)
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("content-disposition", downloadDisposition(download.fileName))
      .type(download.mediaType);

  const sendDownload = (reply: FastifyReply, download: DeviceDownload): FastifyReply =>
    downloadHeaders(reply, download).send(Buffer.from(download.bytes));

  device.get("/data-export/archive", async (request, reply) => {
    const authenticated = await authenticate(request);
    const exportArchive = options.exportArchive ?? options.rejectNotAllowed();
    const wanted = dataExportRange(new URLSearchParams(rawQuery(request)));
    if (!wanted) return options.rejectBody(400);
    const download = exportArchive({
      authentication: authenticated.authentication,
      exportId: wanted.exportId,
    });
    if (!download)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "Data export was not found");
    const { offset } = wanted;
    const length = Math.min(wanted.length ?? download.sizeBytes, download.sizeBytes - offset);
    if (length < 1) return options.rejectBody(400);
    return downloadHeaders(reply, download)
      .header("content-length", String(length))
      .send(createReadStream(download.filePath, { start: offset, end: offset + length - 1 }));
  });

  device.get("/files/content/:fileId", async (request, reply) => {
    const authenticated = await authenticate(request);
    const readFile = options.readFile ?? options.rejectNotAllowed();
    if (rawQuery(request) !== "") return options.rejectBody(400);
    const fileId = (request.params as { readonly fileId: string }).fileId;
    return sendDownload(
      reply,
      await readFile({ authentication: authenticated.authentication, fileId }),
    );
  });

  device.get("/files/sent/:ref", async (request, reply) => {
    const authenticated = await authenticate(request);
    const readSentFile = options.readSentFile ?? options.rejectNotAllowed();
    if (rawQuery(request) !== "") return options.rejectBody(400);
    const ref = (request.params as { readonly ref: string }).ref;
    return sendDownload(
      reply,
      await readSentFile({ authentication: authenticated.authentication, ref }),
    );
  });
}
