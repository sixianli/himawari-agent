import {
  DEVICE_ACTION_ID_PATTERN,
  parsePhoneErrandNumbers,
  parsePhoneErrandView,
} from "@himawari-agent/application";
import type { DeviceRoutes } from "./context.js";
import type { DevicePhoneErrands } from "./ports.js";
import { BASE64_BODY } from "./shares-and-files.js";
import { isWholeJpeg } from "./support.js";

export function registerPhoneErrandRoutes(api: DeviceRoutes) {
  const { options, device, authenticate, json, only } = api;
  const phoneErrands = (): DevicePhoneErrands => options.phoneErrands ?? options.rejectNotAllowed();

  device.post("/actions/phone-errand/step", async (request, reply) => {
    const errands = phoneErrands();
    const { device: paired } = await authenticate(request);
    const body = json(request);
    only(body, ["actionId", "picture", "view"]);
    const { actionId, picture } = body;
    const view = parsePhoneErrandView(body["view"]);
    if (
      typeof actionId !== "string" ||
      !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
      typeof picture !== "string" ||
      !BASE64_BODY.test(picture) ||
      view === null
    )
      return options.rejectBody(400);
    const bytes = Buffer.from(picture, "base64");
    if (!isWholeJpeg(bytes)) return options.rejectBody(415);
    const left = new AbortController();
    reply.raw.once("close", () => left.abort());
    const step = await errands.step({
      deviceId: paired.id,
      actionId,
      picture: new Uint8Array(bytes),
      view,
      signal: left.signal,
    });
    if (step.kind === "decided") return options.sendJson(reply, 200, step.decision);
    if (step.kind === "not_under_way")
      return options.sendJson(reply, 409, { code: "PHONE_ERRAND_NOT_UNDER_WAY" });
    return options.sendJson(reply, 503, {
      code: step.kind === "cannot_see" ? "PHONE_ERRAND_CANNOT_SEE" : "PHONE_ERRAND_NO_ANSWER",
    });
  });

  device.post("/actions/phone-errand/numbers", async (request, reply) => {
    const errands = phoneErrands();
    const { device: paired } = await authenticate(request);
    const body = json(request);
    only(body, ["actionId", "numbers"]);
    const { actionId } = body;
    const numbers = parsePhoneErrandNumbers(body["numbers"]);
    if (
      typeof actionId !== "string" ||
      !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
      numbers === null
    )
      return options.rejectBody(400);
    const kept = await errands.numbers({ deviceId: paired.id, actionId, numbers });
    if (!kept) return options.sendJson(reply, 409, { code: "PHONE_ERRAND_NOT_UNDER_WAY" });
    return options.sendJson(reply, 200, { kept });
  });
}
