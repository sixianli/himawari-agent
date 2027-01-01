import { Transform } from "node:stream";
import type { UploadGrantPurpose } from "@himawari-agent/application";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { claimedDeviceId, type DeviceSignedRequest } from "../device-request-signature.js";
import { DEVICE_SHARE_PATH } from "../device-shares.js";
import {
  type AuthenticatedDeviceRequest,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
} from "../paired-device-service.js";
import type { AuthorizedUpload, PerceptionService } from "../perception-service.js";
import {
  DEVICE_API_PREFIX,
  type DeviceApiRouteOptions,
  ESCAPED_SLASH_CHARACTERS,
  header,
  rawQuery,
  requestPath,
  SHARE_BESIDE_FILE_BYTES,
} from "./ports.js";
import { DEVICE_UPLOAD_GRANT_HEADER, SEQUENCE_SEGMENT } from "./support.js";
import { repeatToldAnswers } from "./told-answers.js";

const THREAD_ID_SEGMENT = "[A-Za-z0-9][A-Za-z0-9._:-]{0,127}";

const FILE_ID_SEGMENT = "[A-Za-z0-9](?:[A-Za-z0-9._:-]|%3[Aa]){0,127}";

const ACTION_ID_SEGMENT = "dact_[0-9a-f]{32}";
const LOOK_PICTURE_SEGMENT = "[0-9a-f]{64}";

const DEVICE_API_ROUTES = Object.freeze([
  { method: "GET", path: "sign-in", signed: false },
  { method: "POST", path: "sign-in/setup/options", signed: false },
  { method: "POST", path: "sign-in/setup/finish", signed: false },
  { method: "POST", path: "sign-in/options", signed: false },
  { method: "POST", path: "sign-in/finish", signed: false },
  { method: "GET", path: "account", signed: true },
  { method: "POST", path: "account/close", signed: true },
  { method: "GET", path: "devices", signed: true },
  { method: "POST", path: "devices/rename", signed: true },
  { method: "POST", path: "devices/revoke", signed: true },
  { method: "GET", path: "devices/sources", signed: true },
  { method: "POST", path: "devices/sources", signed: true },
  { method: "GET", path: "passkeys", signed: true },
  { method: "POST", path: "passkeys/options", signed: true },
  { method: "POST", path: "passkeys/finish", signed: true },
  { method: "GET", path: "config", signed: true },
  { method: "GET", path: "models", signed: true },
  { method: "GET", path: "models/jobs", signed: true },
  { method: "POST", path: "models/recheck", signed: true },
  { method: "GET", path: "stream", signed: true },
  { method: "POST", path: "messages", signed: true },
  { method: "POST", path: DEVICE_SHARE_PATH, signed: true },
  { method: "POST", path: "utterances/partial", signed: true },
  { method: "GET", path: "threads", signed: true },
  { method: "POST", path: "approvals/challenge", signed: true },
  { method: "POST", path: "approvals/respond", signed: true },
  { method: "POST", path: "push/register", signed: true },
  { method: "POST", path: "companions", signed: true },
  { method: "POST", path: "gateway", signed: true },
  { method: "GET", path: "home", signed: true },
  { method: "POST", path: "home/act", signed: true },
  { method: "POST", path: "payloads/text/new", signed: true },
  { method: "POST", path: "threads", signed: true },
  { method: "GET", path: "threads/{threadId}", signed: true },
  { method: "GET", path: "threads/{threadId}/execution-stream", signed: true },
  { method: "GET", path: "threads/{threadId}/runs/{runId}/execution", signed: true },
  {
    method: "GET",
    path: "threads/{threadId}/runs/{runId}/execution/images/{sequence}",
    signed: true,
  },
  { method: "GET", path: "threads/{threadId}/browser/live", signed: true },
  { method: "GET", path: "phone/calls/{callId}/live", signed: true },
  { method: "GET", path: "threads/{threadId}/voice", signed: true },
  { method: "GET", path: "voice/front", signed: false },
  { method: "GET", path: "threads/{threadId}/program", signed: true },
  { method: "POST", path: "threads/{threadId}/program/open", signed: true },
  { method: "GET", path: "threads/{threadId}/program/connection", signed: true },
  { method: "POST", path: "voice/pictures", signed: true },
  { method: "POST", path: "voice/pictures/words", signed: true },
  { method: "POST", path: "payloads/text", signed: true },
  { method: "POST", path: "attachments", signed: true },
  { method: "POST", path: "files/begin", signed: true },
  { method: "POST", path: "files/chunk", signed: true },
  { method: "POST", path: "files/complete", signed: true },
  { method: "POST", path: "voice-timing", signed: true },
  { method: "GET", path: "voice-timing", signed: true },
  { method: "POST", path: "uploads/begin", signed: true },
  { method: "POST", path: "perception", signed: true, uploadPurpose: "perception" },
  { method: "POST", path: "perception/media", signed: false, uploadPurpose: "media" },
  { method: "POST", path: "track", signed: true, uploadPurpose: "track" },
  { method: "POST", path: "mirror", signed: true },
  { method: "POST", path: "health/fallback", signed: true },
  { method: "POST", path: "health/fallback/delete", signed: true },
  { method: "GET", path: "usage", signed: true },
  { method: "GET", path: "perception/deletions", signed: true },
  { method: "GET", path: "data-export/archive", signed: true },
  { method: "GET", path: "files/content/{fileId}", signed: true },
  { method: "GET", path: "files/sent/{fileId}", signed: true },
  { method: "POST", path: "usage/report", signed: true },
  { method: "POST", path: "read-problems", signed: true },
  { method: "POST", path: "standby/facts", signed: true },
  { method: "GET", path: "actions", signed: true },
  { method: "POST", path: "actions/claim", signed: true },
  { method: "POST", path: "actions/result", signed: true },
  { method: "POST", path: "actions/files/begin", signed: true },
  { method: "POST", path: "actions/files/chunk", signed: true },
  { method: "POST", path: "actions/files/complete", signed: true },
  { method: "POST", path: "actions/phone-errand/step", signed: true },
  { method: "POST", path: "actions/phone-errand/numbers", signed: true },
  { method: "GET", path: "actions/files/content/{actionId}", signed: true },
  { method: "POST", path: "actions/open", signed: true },
  { method: "POST", path: "presence", signed: true },
  { method: "POST", path: "time-zone", signed: true },
  { method: "POST", path: "notifications/settled", signed: true },
  { method: "POST", path: "actions/supported", signed: true },
  { method: "POST", path: "actions/undo", signed: true },
  { method: "GET", path: "vault", signed: true },
  { method: "GET", path: "vault/usage", signed: true },
  { method: "POST", path: "vault/change", signed: true },
  { method: "POST", path: "vault/approve", signed: true },
  { method: "POST", path: "vault/deny", signed: true },
  { method: "GET", path: "vault/codes", signed: true },
  { method: "POST", path: "vault/codes/answer", signed: true },
  { method: "POST", path: "vault/codes/decline", signed: true },
  { method: "GET", path: "browser/sites", signed: true },
  { method: "POST", path: "browser/sites/sign-out", signed: true },
  { method: "GET", path: "browser/kept-sites", signed: true },
  { method: "POST", path: "browser/kept-sites/clear", signed: true },
  { method: "POST", path: "browser/sign-in", signed: true },
  { method: "POST", path: "passwords/said", signed: true },
  { method: "POST", path: "passwords/open", signed: true },
  { method: "POST", path: "passwords/saved", signed: true },
  { method: "POST", path: "passwords/saved/open", signed: true },
  { method: "GET", path: "browser/chrome", signed: true },
  { method: "POST", path: "browser/chrome/token", signed: true },
  { method: "GET", path: "browser/chrome/socket", signed: false },
  { method: "GET", path: "speech", signed: true },
  { method: "POST", path: "speech", signed: true },
  { method: "POST", path: "connections/list", signed: true },
  { method: "POST", path: "connections/authorization", signed: true },
  { method: "POST", path: "connections/authorization/complete", signed: true },
  { method: "POST", path: "connections/disconnect", signed: true },
  { method: "POST", path: "connections/add", signed: true },
  { method: "POST", path: "connections/remove", signed: true },
  { method: "POST", path: "chat-apps/list", signed: true },
  { method: "POST", path: "chat-apps/read", signed: true },
  { method: "POST", path: "chat-apps/connect", signed: true },
  { method: "POST", path: "chat-apps/disconnect", signed: true },
  { method: "POST", path: "services/logo", signed: true },
  { method: "GET", path: "looks", signed: true },
  { method: "POST", path: "looks/choose", signed: true },
  { method: "POST", path: "looks/make", signed: true },
  { method: "POST", path: "looks/delete", signed: true },
  { method: "GET", path: "looks/pictures/{digest}", signed: true },
] as const);

const DEVICE_UPLOAD_PURPOSES: ReadonlyMap<string, UploadGrantPurpose> = new Map(
  DEVICE_API_ROUTES.flatMap((route) =>
    "uploadPurpose" in route ? [[route.path, route.uploadPurpose] as const] : [],
  ),
);

const DEVICE_ROUTE_PATTERNS = DEVICE_API_ROUTES.map((route) => ({
  method: route.method,
  pattern: new RegExp(
    `^${route.path.replace("{threadId}", THREAD_ID_SEGMENT).replace("{runId}", THREAD_ID_SEGMENT).replace("{callId}", THREAD_ID_SEGMENT).replace("{fileId}", FILE_ID_SEGMENT).replace("{sequence}", SEQUENCE_SEGMENT).replace("{actionId}", ACTION_ID_SEGMENT).replace("{digest}", LOOK_PICTURE_SEGMENT)}$`,
    "u",
  ),
}));

const TWICE_THE_BODY_PATHS = new Set(["looks/make"]);

const BASE64_CARRYING_PATHS = new Set([
  "attachments",
  "files/chunk",
  "actions/files/chunk",
  "actions/phone-errand/step",
]);

export type DeviceUploads = WeakMap<
  FastifyRequest,
  { readonly authorized: AuthorizedUpload; readonly device: AuthenticatedDeviceRequest }
>;

export function handleDeviceRequests(device: FastifyInstance, options: DeviceApiRouteOptions) {
  const uploads: DeviceUploads = new WeakMap();
  const requestBodyLimit = (request: FastifyRequest) => {
    const limit = options.configuration().limits["device.request.body_bytes"];
    const path = requestPath(request).slice(DEVICE_API_PREFIX.length + 1);
    if (path === DEVICE_SHARE_PATH)
      return options.configuration().limits["device.upload.file_bytes"] + SHARE_BESIDE_FILE_BYTES;
    if (TWICE_THE_BODY_PATHS.has(path)) return limit * 2;
    return BASE64_CARRYING_PATHS.has(path) ? limit * ESCAPED_SLASH_CHARACTERS : limit;
  };
  const bodyLimit = (request: FastifyRequest) =>
    uploads.get(request)?.authorized.grant.bytes ?? requestBodyLimit(request);
  const tooLarge = (request: FastifyRequest): Error => {
    const upload = uploads.get(request);
    if (upload)
      return new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
        limit: upload.authorized.grant.bytes,
        key: "device.upload.file_bytes",
      });
    try {
      return options.rejectBody(413);
    } catch (error) {
      return error as Error;
    }
  };
  device.removeAllContentTypeParsers();
  device.addContentTypeParser("*", (request, payload, done) => {
    if (uploads.has(request)) return done(null, payload);
    const chunks: Buffer[] = [];
    payload.on("data", (chunk: Buffer) => chunks.push(chunk));
    payload.once("error", (error) => done(error));
    payload.once("end", () => done(null, Buffer.concat(chunks)));
  });
  device.addHook("preParsing", async (request, _reply, payload) => {
    const limit = bodyLimit(request);
    let received = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received <= limit) return callback(null, chunk);
        callback(tooLarge(request));
      },
    });
    payload.once("error", (error) => bounded.destroy(error));
    return payload.pipe(bounded);
  });
  device.addHook("onRequest", async (request) => {
    const path = requestPath(request).slice(DEVICE_API_PREFIX.length + 1);
    if (
      !DEVICE_ROUTE_PATTERNS.some(
        (route) => route.method === request.method && route.pattern.test(path),
      )
    )
      options.rejectNotAllowed();
    const token = header(request, DEVICE_UPLOAD_GRANT_HEADER);
    const purpose = DEVICE_UPLOAD_PURPOSES.get(path);
    if (token !== undefined) {
      if (!options.perception) options.rejectNotAllowed();
      if (purpose === undefined || request.method !== "POST")
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_PATH, 403);
      const authorized = await (options.perception as PerceptionService).authorizeUpload({
        token,
        purpose,
      });
      uploads.set(request, {
        authorized,
        device: await options.devices.authenticateStored(authorized.grant.deviceId),
      });
    }
    if (path === DEVICE_SHARE_PATH) {
      const claimed = claimedDeviceId(header(request, "signature-input"));
      if (claimed !== undefined) await options.devices.authenticateStored(claimed);
      else await authenticate(request);
    }
    const declared = Number(header(request, "content-length") ?? "0");
    if (Number.isFinite(declared) && declared > bodyLimit(request)) throw tooLarge(request);
  });

  const signed = (request: FastifyRequest): DeviceSignedRequest & { readonly body: Uint8Array } => {
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (body.length > requestBodyLimit(request)) options.rejectBody(413);
    return {
      method: request.method,
      authority: header(request, "host") ?? "",
      path: requestPath(request),
      rawQuery: rawQuery(request),
      signatureInput: header(request, "signature-input"),
      signature: header(request, "signature"),
      contentDigest: header(request, "content-digest"),
      contentType: header(request, "content-type"),
      body,
    };
  };
  const toldAnswers = repeatToldAnswers(device, {
    stillAllowed: async (request) => {
      const claimed = claimedDeviceId(header(request, "signature-input"));
      if (claimed !== undefined) await options.devices.authenticateStored(claimed);
    },
  });
  const authenticate = async (request: FastifyRequest) => {
    const authenticated = await options.devices.authenticate({
      request: signed(request),
      expectedAuthority: options.publicOrigin.host,
    });
    toldAnswers.recognised(request);
    return authenticated;
  };
  const json = (request: FastifyRequest): Record<string, unknown> => {
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const type = header(request, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (type !== "application/json") options.rejectBody(415);
    try {
      const parsed: unknown = JSON.parse(body.toString("utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {}
    return options.rejectBody(400);
  };

  device.all("/", async () => options.rejectNotAllowed());
  device.all("/*", async () => options.rejectNotAllowed());
  return { authenticate, json, signed, uploads };
}
