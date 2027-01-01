import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { type DeviceBrowserPort, MACHINE_STRING, rawQuery } from "./ports.js";
import { DEVICE_BROWSER_VALUE_CHARACTERS } from "./support.js";

const DEVICE_BROWSER_SIGN_IN_FIELDS = ["username", "password"] as const;

export const DEVICE_BROWSER_HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;

export function registerBrowserRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json, only } = api;
  const browser = (authenticated: AuthenticatedDeviceRequest): DeviceBrowserPort =>
    options.browser?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  device.get("/browser/chrome", async (request, reply) => {
    const authenticated = await authenticate(request);
    if (rawQuery(request) !== "") options.rejectBody(400);
    return options.sendJson(reply, 200, browser(authenticated).chrome());
  });

  device.post("/browser/chrome/token", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    browser(authenticated);
    if (authenticated.device.kind !== "mac" || !options.chromeTokens)
      return options.rejectNotAllowed();
    return options.sendJson(
      reply,
      200,
      options.chromeTokens.issue({
        ...scope(authenticated.authentication),
        deviceId: authenticated.device.id,
      }),
    );
  });

  device.get("/phone/calls/:callId/live", async (_request, reply) =>
    options.sendJson(reply.header("upgrade", "websocket"), 426, {
      error: "DEVICE_PHONE_CALL_NEEDS_WEBSOCKET",
    }),
  );

  device.get("/browser/chrome/socket", async (_request, reply) =>
    options.sendJson(reply.header("upgrade", "websocket"), 426, {
      error: "DEVICE_BROWSER_CHROME_NEEDS_WEBSOCKET",
    }),
  );

  device.get("/browser/sites", async (request, reply) => {
    const authenticated = await authenticate(request);
    if (rawQuery(request) !== "") options.rejectBody(400);
    return options.sendJson(reply, 200, { sites: await browser(authenticated).sites() });
  });

  device.post("/browser/sites/sign-out", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["host"]);
    const host = body["host"];
    if (typeof host !== "string" || !DEVICE_BROWSER_HOST.test(host)) options.rejectBody(400);
    return options.sendJson(reply, 200, {
      sites: await browser(authenticated).signOut(host as string),
    });
  });

  device.get("/browser/kept-sites", async (request, reply) => {
    const authenticated = await authenticate(request);
    if (rawQuery(request) !== "") options.rejectBody(400);
    return options.sendJson(reply, 200, { sites: await browser(authenticated).keptSites() });
  });

  device.post("/browser/kept-sites/clear", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["host", "everything"]);
    const { host, everything } = body;
    if (everything === true && host === undefined)
      return options.sendJson(reply, 200, {
        sites: await browser(authenticated).clearAllKeptSites(),
      });
    if (everything !== undefined || typeof host !== "string" || !DEVICE_BROWSER_HOST.test(host))
      options.rejectBody(400);
    return options.sendJson(reply, 200, {
      sites: await browser(authenticated).clearKeptSite(host as string),
    });
  });

  device.post("/browser/sign-in", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["threadId", "values"]);
    const threadId = body["threadId"];
    const raw = body["values"];
    if (typeof threadId !== "string" || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) options.rejectBody(400);
    const entries = Object.entries(raw as Record<string, unknown>);
    if (
      entries.length === 0 ||
      entries.some(
        ([name, value]) =>
          !(DEVICE_BROWSER_SIGN_IN_FIELDS as readonly string[]).includes(name) ||
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > DEVICE_BROWSER_VALUE_CHARACTERS,
      )
    )
      options.rejectBody(400);
    const outcome = await browser(authenticated).signIn({
      threadId: threadId as string,
      values: Object.fromEntries(entries) as Record<string, string>,
    });
    if (outcome.kind === "refused") return options.sendJson(reply, 409, { code: outcome.code });
    return options.sendJson(reply, 200, { page: outcome.page, filled: outcome.filled });
  });
}
