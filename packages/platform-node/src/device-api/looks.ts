import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import type { DeviceLooksPort } from "./ports.js";

const LOOK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

export function registerLooksRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, only } = api;
  const looks = (authenticated: AuthenticatedDeviceRequest): DeviceLooksPort =>
    options.looks?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  device.get("/looks", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(reply, 200, await looks(authenticated).list());
  });

  device.post("/looks/choose", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["look"]);
    const { look } = body;
    if (typeof look !== "string" || !LOOK_ID.test(look)) return options.rejectBody(400);
    const chosen = await looks(authenticated).choose(look);
    if (!chosen) return options.sendJson(reply, 404, { code: "LOOK_NOT_FOUND" });
    return options.sendJson(reply, 200, chosen);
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
