import type { AccountDeletion } from "../account-deletion.js";
import type { DeviceSignInService } from "../device-sign-in.js";
import { presentPairedDevice, registerSignInRoutes } from "../device-sign-in-routes.js";
import { PAIRED_DEVICE_ERROR_CODES, PairedDeviceError } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import type { HeldDeviceStreams } from "./held-streams.js";

export interface AccountRoutesNeeds {
  readonly heldStreams: HeldDeviceStreams;
}

export function registerAccountRoutes(api: DeviceRoutes, { heldStreams }: AccountRoutesNeeds) {
  const { options, device, json, authenticate, scope, only, perception } = api;
  const signIn = (): DeviceSignInService => options.signIn ?? options.rejectNotAllowed();

  registerSignInRoutes(device, { signIn, json, sendJson: options.sendJson });

  const account = (): AccountDeletion => options.account ?? options.rejectNotAllowed();

  device.get("/account", async (request, reply) => {
    await authenticate(request);
    return options.sendJson(reply, 200, await account().preview());
  });

  device.post("/account/close", async (request, reply) => {
    const authenticated = await authenticate(request);
    only(json(request), []);
    if (!authenticated.confirmed)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.CONFIRMATION_REQUIRED, 403);
    return options.sendJson(reply, 200, await account().close());
  });

  const deviceChange = (body: Record<string, unknown>, extra: readonly string[] = []) => {
    only(body, ["deviceId", "expectedRevision", ...extra]);
    if (
      typeof body["deviceId"] !== "string" ||
      !/^dev_[A-Za-z0-9_-]{22}$/u.test(body["deviceId"]) ||
      !Number.isSafeInteger(body["expectedRevision"]) ||
      (body["expectedRevision"] as number) < 0
    )
      options.rejectBody(400);
    return {
      deviceId: body["deviceId"] as string,
      expectedRevision: body["expectedRevision"] as number,
    };
  };

  device.get("/devices", async (request, reply) => {
    const authenticated = await authenticate(request);
    const devices = await options.devices.list(scope(authenticated.authentication));
    return options.sendJson(reply, 200, {
      thisDeviceId: authenticated.device.id,
      devices: devices
        .filter((listed) => listed.status === "active")
        .map((listed) => ({
          ...presentPairedDevice(listed),
          online: (heldStreams.get(listed.id) ?? []).some((held) => held.path === "stream"),
        })),
      server: {
        origin: options.publicOrigin.origin,
        since: options.signIn ? await options.signIn.firstPasskeyAt() : null,
      },
    });
  });

  device.get("/devices/sources", async (request, reply) => {
    const authenticated = await authenticate(request);
    const within = scope(authenticated.authentication);
    const [devices, messagesKept] = await Promise.all([
      options.devices.sources(within),
      perception().keptMessages(within),
    ]);
    return options.sendJson(reply, 200, { devices, messagesKept });
  });

  device.post("/devices/sources", async (request, reply) => {
    const authenticated = await authenticate(request);
    const recorded = await options.devices.recordSources(authenticated.device, json(request));
    if (!recorded) return options.rejectBody(400);
    return options.sendJson(reply, 200, {});
  });

  device.post("/devices/rename", async (request, reply) => {
    const authenticated = await authenticate(request);
    const body = json(request);
    const target = deviceChange(body, ["name"]);
    if (typeof body["name"] !== "string") options.rejectBody(400);
    const renamed = await options.devices.rename({
      ...scope(authenticated.authentication),
      ...target,
      name: body["name"] as string,
    });
    return options.sendJson(reply, 200, { device: presentPairedDevice(renamed) });
  });

  device.post("/devices/revoke", async (request, reply) => {
    const authenticated = await authenticate(request);
    const target = deviceChange(json(request));
    if (target.deviceId !== authenticated.device.id && !authenticated.confirmed)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.CONFIRMATION_REQUIRED, 403);
    const revoked = await options.devices.revoke({
      ...scope(authenticated.authentication),
      ...target,
    });
    return options.sendJson(reply, 200, { device: presentPairedDevice(revoked) });
  });

  device.get("/passkeys", async (request, reply) => {
    await authenticate(request);
    return options.sendJson(reply, 200, await signIn().passkeyStatus());
  });

  device.post("/passkeys/options", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      200,
      await signIn().addPasskeyOptions(authenticated.device.id, json(request)),
    );
  });

  device.post("/passkeys/finish", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(
      reply,
      201,
      await signIn().addPasskeyFinish(authenticated.device.id, json(request)),
    );
  });
}
