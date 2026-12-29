import type { PairedDeviceScope } from "@himawari-agent/application";
import {
  type ClientGateway,
  findClientCapability,
  requiredClientTier,
} from "@himawari-agent/gateway-contracts";
import { generateSetupCode, writeSetupCode } from "@himawari-agent/platform-node";
import {
  buildDeviceTestRequest,
  type DeviceTestKeyPair,
  generateDeviceTestKeyPair,
  SoftwarePasskey,
} from "@himawari-agent/testing";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";

export interface ProductionDeviceResponse {
  readonly statusCode: number;
  readonly body: string;
  readonly rawPayload: Buffer;
  readonly headers: Record<string, string | string[] | number | undefined>;
  json(): unknown;
}

export interface ProductionDeviceClient {
  readonly deviceId: string;
  readonly keys: DeviceTestKeyPair;
  readonly confirm: DeviceTestKeyPair;
  request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    options?: { readonly confirmNonce?: string; readonly query?: string },
  ): Promise<ProductionDeviceResponse>;
  gateway(message: Record<string, unknown>): Promise<ProductionDeviceResponse>;
  on(app: FastifyInstance): ProductionDeviceClient;
}

export async function signInProductionDevice(input: {
  readonly app: FastifyInstance;
  readonly origin: string;
  readonly stateRoot: string;
  readonly scope: PairedDeviceScope;
  readonly now: () => Date;
  readonly passkey?: SoftwarePasskey;
  readonly name?: string;
}): Promise<ProductionDeviceClient> {
  const host = new URL(input.origin).host;
  const passkey = input.passkey ?? new SoftwarePasskey(input.origin);
  const keys = generateDeviceTestKeyPair();
  const confirm = generateDeviceTestKeyPair();
  const device = {
    kind: "iphone",
    name: input.name ?? "Andy iPhone",
    releaseChannel: "direct",
    devicePublicKey: keys.publicKeySpkiBase64,
    confirmPublicKey: confirm.publicKeySpkiBase64,
  };
  const post = (url: string, body: unknown) =>
    input.app.inject({
      method: "POST",
      url: `/api/device/v1/sign-in/${url}`,
      headers: { host, "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
  const code = generateSetupCode();
  await writeSetupCode({
    stateRoot: input.stateRoot,
    scope: input.scope,
    code,
    now: input.now(),
    minutes: 15,
  });
  const options = await post("setup/options", { setupCode: code, device });
  expect(options.statusCode, options.body).toBe(200);
  const started = options.json() as {
    flowId: string;
    publicKey: Parameters<SoftwarePasskey["create"]>[0];
  };
  const finished = await post("setup/finish", {
    flowId: started.flowId,
    credential: passkey.create(started.publicKey),
  });
  expect(finished.statusCode, finished.body).toBe(201);
  const deviceId = (finished.json() as { device: { id: string } }).device.id;

  return deviceClient({
    app: input.app,
    origin: input.origin,
    now: input.now,
    deviceId,
    keys,
    confirm,
  });
}

function deviceClient(input: {
  readonly app: FastifyInstance;
  readonly origin: string;
  readonly now: () => Date;
  readonly deviceId: string;
  readonly keys: DeviceTestKeyPair;
  readonly confirm: DeviceTestKeyPair;
}): ProductionDeviceClient {
  const { deviceId, keys, confirm } = input;
  const request: ProductionDeviceClient["request"] = async (method, path, body, options = {}) => {
    const signed = buildDeviceTestRequest({
      method,
      origin: input.origin,
      path,
      ...(options.query ? { query: options.query } : {}),
      ...(body instanceof Uint8Array
        ? { body, contentType: "application/octet-stream" }
        : body === undefined
          ? {}
          : { body: JSON.stringify(body) }),
      deviceId,
      deviceKey: keys.privateKey,
      createdAtSeconds: Math.floor(input.now().valueOf() / 1000),
      ...(options.confirmNonce
        ? { confirmKey: confirm.privateKey, nonce: options.confirmNonce }
        : {}),
    });
    const url = new URL(signed.url);
    const response = await input.app.inject({
      method,
      url: url.pathname + url.search,
      headers: signed.headers,
      ...(signed.body ? { payload: signed.body } : {}),
    });
    return {
      statusCode: response.statusCode,
      body: response.body,
      rawPayload: response.rawPayload,
      headers: response.headers,
      json: () => response.json(),
    };
  };

  return {
    deviceId,
    keys,
    confirm,
    request,
    on: (app) => deviceClient({ ...input, app }),
    async gateway(message) {
      const entry = findClientCapability(
        message["gateway"] as ClientGateway,
        String(message["type"]),
      );
      if (!entry || requiredClientTier(entry, message["payload"]) !== "change")
        return request("POST", "/api/device/v1/gateway", message);
      const issued = await request("POST", "/api/device/v1/approvals/challenge", {});
      expect(issued.statusCode, issued.body).toBe(201);
      return request("POST", "/api/device/v1/gateway", message, {
        confirmNonce: (issued.json() as { challenge: string }).challenge,
      });
    },
  };
}
