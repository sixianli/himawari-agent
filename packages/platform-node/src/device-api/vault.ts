import type { VaultService } from "@himawari-agent/application";
import type { AuthenticatedDeviceRequest } from "../paired-device-service.js";
import type { DeviceRoutes } from "./context.js";
import { rawQuery } from "./ports.js";

function presentVaultSnapshot(snapshot: Awaited<ReturnType<VaultService["snapshot"]>>) {
  return {
    manifest: snapshot.manifest
      ? { version: snapshot.manifest.version, signature: snapshot.manifest.signature }
      : null,
    items: snapshot.items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      origins: item.origins,
      fields: item.fields,
      version: item.version,
      backgroundAllowed: item.backgroundAllowed,
      wrappedKey: item.wrappedKey,
      ciphertexts: item.ciphertexts,
      updatedAt: item.updatedAt,
    })),
    pending: snapshot.pending.map((request) => ({
      id: request.id,
      nonce: request.nonce,
      itemIds: request.itemIds,
      itemVersions: request.itemVersions,
      origin: request.origin,
      pageVersion: request.pageVersion,
      ephemeralPublicKey: request.ephemeralPublicKey,
      expiresAt: request.expiresAt,
      createdAt: request.createdAt,
      purpose: request.purpose,
      newLogin: request.newLogin,
    })),
  };
}

export function registerVaultRoutes(api: DeviceRoutes) {
  const { options, scope, device, authenticate, json } = api;
  const vault = (authenticated: AuthenticatedDeviceRequest): VaultService =>
    options.vault?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

  device.get("/vault", async (request, reply) => {
    const authenticated = await authenticate(request);
    const snapshot = await vault(authenticated).snapshot(scope(authenticated.authentication));
    return options.sendJson(reply, 200, presentVaultSnapshot(snapshot));
  });

  device.get("/vault/usage", async (request, reply) => {
    const authenticated = await authenticate(request);
    const itemId = new URLSearchParams(rawQuery(request)).get("itemId");
    const entries = await vault(authenticated).usage(scope(authenticated.authentication), itemId);
    return options.sendJson(reply, 200, { usage: entries });
  });

  device.post("/vault/change", async (request, reply) => {
    const authenticated = await authenticate(request);
    const manifest = await vault(authenticated).applyDeviceChange(
      scope(authenticated.authentication),
      json(request),
    );
    return options.sendJson(reply, 200, { manifest });
  });

  device.post("/vault/approve", async (request, reply) => {
    const authenticated = await authenticate(request);
    await vault(authenticated).approve(
      scope(authenticated.authentication),
      { deviceId: authenticated.device.id, confirmed: authenticated.confirmed },
      json(request),
    );
    return options.sendJson(reply, 200, { approved: true });
  });

  device.post("/vault/deny", async (request, reply) => {
    const authenticated = await authenticate(request);
    await vault(authenticated).deny(scope(authenticated.authentication), json(request));
    return options.sendJson(reply, 200, { denied: true });
  });

  device.get("/vault/codes", async (request, reply) => {
    const authenticated = await authenticate(request);
    return options.sendJson(reply, 200, {
      requests: vault(authenticated).pendingCodes(scope(authenticated.authentication)),
    });
  });

  device.post("/vault/codes/answer", async (request, reply) => {
    const authenticated = await authenticate(request);
    vault(authenticated).answerCode(scope(authenticated.authentication), json(request));
    return options.sendJson(reply, 200, { answered: true });
  });

  device.post("/vault/codes/decline", async (request, reply) => {
    const authenticated = await authenticate(request);
    vault(authenticated).declineCode(scope(authenticated.authentication), json(request));
    return options.sendJson(reply, 200, { declined: true });
  });
}
