import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import {
  type DeviceLooksPort,
  header,
  LOOK_PROBLEMS,
  LookProblem,
  type LookProblemCode,
} from "./ports.js";

const PHOTO_TYPES = new Set(["image/png", "image/jpeg"]);
const MAKE_STATUS: Readonly<Record<LookProblemCode, number>> = {
  [LOOK_PROBLEMS.UNAVAILABLE]: 503,
  [LOOK_PROBLEMS.BUSY]: 409,
  [LOOK_PROBLEMS.MONTH_USED_UP]: 409,
  [LOOK_PROBLEMS.NOT_ALLOWED]: 422,
  [LOOK_PROBLEMS.UNREADABLE]: 422,
  [LOOK_PROBLEMS.NOT_DRAWN]: 503,
  [LOOK_PROBLEMS.GONE]: 404,
};
const LOOK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

export function registerLooksRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, only } = api;
  const looks = (authenticated: AuthenticatedDeviceRequest): DeviceLooksPort =>
    options.looks?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  const lookIn = (body: Record<string, unknown>): string => {
    only(body, ["look"]);
    const { look } = body;
    return typeof look === "string" && LOOK_ID.test(look) ? look : options.rejectBody(400);
  };

  device.get("/looks", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(reply, 200, await looks(authenticated).list());
  });

  device.post("/looks/choose", async (request, reply) => {
    const authenticated = await authenticate(request);
    const look = lookIn(json(request));
    const chosen = await looks(authenticated).choose(look);
    if (!chosen) return options.sendJson(reply, 404, { code: LOOK_PROBLEMS.GONE });
    return options.sendJson(reply, 200, chosen);
  });

  device.post("/looks/make", async (request, reply) => {
    const authenticated = await authenticate(request);
    const photo = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    if (!PHOTO_TYPES.has(header(request, "content-type") ?? "") || photo.length === 0)
      return options.rejectBody(415);
    const gone = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    try {
      const made = await looks(authenticated).make(new Uint8Array(photo), gone.signal);
      return options.sendJson(reply, 200, made);
    } catch (error) {
      if (!(error instanceof LookProblem)) throw error;
      request.log.warn({ event: "look.not_made", code: error.code, refusal: error.refusal });
      return options.sendJson(reply, MAKE_STATUS[error.code], {
        code: error.code,
        ...(error.refusal ? { refusal: error.refusal } : {}),
      });
    }
  });

  device.post("/looks/delete", async (request, reply) => {
    const authenticated = await authenticate(request);
    const look = lookIn(json(request));
    const left = await looks(authenticated).remove(look);
    if (!left) return options.sendJson(reply, 404, { code: LOOK_PROBLEMS.GONE });
    return options.sendJson(reply, 200, left);
  });

  device.get("/looks/pictures/:digest", async (request, reply) => {
    const authenticated = await authenticate(request);
    const { digest } = request.params as { readonly digest: string };
    const picture = await looks(authenticated).picture(digest);
    if (!picture) return options.sendJson(reply, 404, { code: "LOOK_PICTURE_NOT_FOUND" });
    return reply
      .code(200)
      .header("cache-control", "private, max-age=31536000, immutable")
      .type("image/webp")
      .send(Buffer.from(picture.buffer, picture.byteOffset, picture.byteLength));
  });
}
