import { DEVICE_BROWSER_HOST } from "./browser.js";
import { CONNECTION_NAME_PATTERN } from "./connections.js";
import type { DeviceRoutes } from "./context.js";
import type { OutsideService } from "./ports.js";

export function registerServiceLogosRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, only } = api;
  const outsideService = (body: Readonly<Record<string, unknown>>): OutsideService => {
    only(body, ["kind", "name", "host"]);
    const { kind, name, host } = body;
    if (kind === "site" && name === undefined && typeof host === "string")
      if (DEVICE_BROWSER_HOST.test(host)) return { kind, host };
    if ((kind === "app" || kind === "chat_app") && host === undefined)
      if (typeof name === "string" && CONNECTION_NAME_PATTERN.test(name)) return { kind, name };
    return options.rejectBody(400);
  };

  device.post("/services/logo", async (request, reply) => {
    const authenticated = await authenticate(request);
    const logos =
      options.serviceLogos?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
    return options.sendJson(reply, 200, await logos.read(outsideService(json(request))));
  });
}
