import type { DeviceRoutes } from "./context.js";
import { DEVICE_PASSWORD_OUTCOMES, MACHINE_STRING } from "./ports.js";
import { DEVICE_BROWSER_VALUE_CHARACTERS } from "./support.js";

export function registerPasswordsRoutes(api: DeviceRoutes) {
  const { device, authenticate, json, options, scope, only } = api;
  device.post("/passwords/said", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["threadId", "outcome"]);
    const { threadId, outcome } = body;
    if (typeof threadId !== "string" || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
    const known = DEVICE_PASSWORD_OUTCOMES.find((name) => name === outcome);
    if (!known) return options.rejectBody(400);
    const passwords =
      options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
    return options.sendJson(reply, 200, {
      said: await passwords.say({ threadId: threadId as string, outcome: known }),
    });
  });

  device.post("/passwords/open", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["approvalRequestId", "password"]);
    const { approvalRequestId, password } = body;
    if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
      options.rejectBody(400);
    if (
      typeof password !== "string" ||
      password.length === 0 ||
      password.length > DEVICE_BROWSER_VALUE_CHARACTERS
    )
      options.rejectBody(400);
    const passwords =
      options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
    const opening = await passwords.open({
      approvalRequestId: approvalRequestId as string,
      password: password as string,
    });
    return opening === "opened"
      ? options.sendJson(reply, 200, { opened: true })
      : options.sendJson(reply, 409, { code: opening });
  });

  device.post("/passwords/saved", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["approvalRequestId"]);
    const { approvalRequestId } = body;
    if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
      return options.rejectBody(400);
    const passwords =
      options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
    const asked = await passwords.askSaved(approvalRequestId);
    return asked
      ? options.sendJson(reply, 200, { requestId: asked.requestId })
      : options.sendJson(reply, 409, { code: "failed" });
  });

  device.post("/passwords/saved/open", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    only(body, ["approvalRequestId", "requestId"]);
    const { approvalRequestId, requestId } = body;
    if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
      return options.rejectBody(400);
    if (typeof requestId !== "string" || !MACHINE_STRING.test(requestId))
      return options.rejectBody(400);
    const passwords =
      options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
    const opening = await passwords.openSaved({ approvalRequestId, requestId });
    return opening === "opened"
      ? options.sendJson(reply, 200, { opened: true })
      : options.sendJson(reply, 409, { code: opening });
  });
}
