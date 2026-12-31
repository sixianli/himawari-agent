import path from "node:path";
import {
  type ClockPort,
  createProactiveSeal,
  GMAIL_SOURCE,
  type IdGeneratorPort,
  type PayloadProtectorPort,
  type ProductConfiguration,
} from "@himawari-agent/application";
import { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import {
  AccountDeletion,
  buildHttpGatewayServer,
  createGoogleOAuth,
  DeviceSignInService,
  FileSetupCodeSource,
  initializeStateRoot,
  PROJECTS_GITHUB_SECRET_PURPOSE,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { createConfiguredAppConnections } from "./configured-app-connections.js";
import { httpListener } from "./http-listener.js";
import {
  ProductionChatAppConnections,
  productionChatAppAdapters,
} from "./production-chat-app-connections.js";
import { uninstallProjectGithub } from "./production-project-github.js";
import { takeOverStateRoot } from "./state-root-takeover.js";

export const CLOSED_ACCOUNT_CHECK_MS = 60_000;
export const CLOSED_ACCOUNT_APPS_LIMIT_MS = 24 * 60 * 60 * 1000;

export interface ClosedAccountRuntimeInput {
  readonly configuration: ProductConfiguration;
  readonly protector: PayloadProtectorPort;
  readonly resolveSecret: (ref: string, version: string) => Promise<string>;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly output: NodeJS.WritableStream;
  readonly errorOutput: NodeJS.WritableStream;
  readonly standby?: boolean;
  readonly checkMs?: number;
  readonly fetch?: typeof fetch;
  readonly onRestored: () => void;
}

export interface ClosedAccountRuntime {
  readonly listenAddress: string;
  stop(): Promise<void>;
}

async function signOutEveryDevice(
  repository: SqliteProductStateRepository,
  configuration: ProductConfiguration,
  now: string,
): Promise<number> {
  const store = repository.pairedDevices();
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const devices = (await store.listDevices(scope)).filter(({ status }) => status !== "revoked");
  for (const device of devices)
    await store.revokeDevice({
      ...scope,
      deviceId: device.id,
      expectedRevision: device.revision,
      now,
    });
  return devices.length;
}

async function disconnectChatApps(
  repository: SqliteProductStateRepository,
  input: ClosedAccountRuntimeInput,
  signal: AbortSignal,
): Promise<void> {
  const { configuration, protector, ids, clock } = input;
  const { ownerId, agentId } = configuration;
  await new ProductionChatAppConnections({
    scope: { ownerId, agentId },
    adapters: productionChatAppAdapters(),
    store: repository.chatApps(),
    seal: createProactiveSeal({
      payloads: repository.payloadStore(ownerId, agentId),
      protector,
      ids,
    }),
    publicOrigin: configuration.publicOrigin,
    now: () => clock.now(),
  }).disconnectAll(signal);
}

async function revokeGmail(
  repository: SqliteProductStateRepository,
  input: ClosedAccountRuntimeInput,
): Promise<readonly string[]> {
  const { configuration, protector, ids } = input;
  const scope = { ownerId: configuration.ownerId, agentId: configuration.agentId };
  const store = repository.proactive();
  const seal = createProactiveSeal({
    payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
    protector,
    ids,
  });
  const oauth = createGoogleOAuth({
    clientId: "",
    clientSecret: "",
    redirectUri: "",
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
  const source = GMAIL_SOURCE.name;
  const unreachable: string[] = [];
  for (const { accountKey, tokenRef } of await store.listConnections({ ...scope, source })) {
    const token = await seal.open({ ...scope, ref: tokenRef });
    if (token && !(await oauth.revoke(token).catch(() => false))) {
      unreachable.push(source);
      continue;
    }
    const released = await store.removeSource({ ...scope, source, accountKey });
    if (released.length > 0) await seal.release({ ...scope, refs: released });
  }
  return unreachable;
}

export async function startClosedAccountRuntime(
  input: ClosedAccountRuntimeInput,
): Promise<ClosedAccountRuntime> {
  const { configuration, clock, output, errorOutput } = input;
  const { http } = configuration;
  if (!http) throw new Error("CLOSED_ACCOUNT_HTTP_REQUIRED");
  const report = (event: string, fields: Readonly<Record<string, string | number>> = {}) =>
    writeServiceDiagnostic(output, { component: "agent-service", event, ...fields });
  const layout = await initializeStateRoot(configuration.stateRoot, configuration.runtimeDirectory);
  const repository = await SqliteProductStateRepository.open({
    standby: input.standby === true,
    stateRoot: configuration.stateRoot,
    databasePath: path.join(layout.data, "product.sqlite"),
  });
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const stopping = new AbortController();
  let checking: Promise<void> = Promise.resolve();
  let listener: ReturnType<typeof httpListener> | undefined;
  const stop = async () => {
    stopped = true;
    stopping.abort();
    clearTimeout(timer);
    await listener?.close();
    await checking;
    await repository.close();
  };
  try {
    if (input.standby === true) await takeOverStateRoot({ repository, output });
    report("account.devices_signed_out", {
      devices: await signOutEveryDevice(repository, configuration, clock.now()),
    });
    const account = new AccountDeletion({
      stateRoot: configuration.stateRoot,
      now: () => new Date(clock.now()),
      onRestored: input.onRestored,
    });
    const disconnectApps = async (): Promise<readonly string[]> => {
      const connections = await createConfiguredAppConnections({
        configuration,
        repository,
        protector: input.protector,
        ids: input.ids,
        clock,
        resolveSecret: input.resolveSecret,
        onFailure: () => undefined,
        ...(input.fetch ? { fetch: input.fetch } : {}),
      });
      await disconnectChatApps(repository, input, stopping.signal);
      const githubLeft = await uninstallProjectGithub(configuration, input.fetch).then(
        () => [],
        () => [PROJECTS_GITHUB_SECRET_PURPOSE],
      );
      return [
        ...(await connections.revokeAll()),
        ...(await revokeGmail(repository, input)),
        ...githubLeft,
      ];
    };
    const check = async () => {
      const closing = await account.beginErasing();
      if (!closing?.erasingSince || closing.appsDisconnectedAt) return;
      const unreachable = await disconnectApps();
      for (const app of unreachable) report("account.app_revoke_retry", { app });
      const waitedMs = Date.parse(clock.now()) - Date.parse(closing.erasingSince);
      if (unreachable.length > 0 && waitedMs < CLOSED_ACCOUNT_APPS_LIMIT_MS) return;
      await account.appsDisconnected();
      report("account.ready_to_erase", { appsNotReached: unreachable.length });
    };
    const checkAgain = () => {
      checking = check()
        .catch((error: unknown) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "account.erase_check_failed",
            code: stableErrorCode(error),
          }),
        )
        .then(() => {
          if (!stopped) timer = setTimeout(checkAgain, input.checkMs ?? CLOSED_ACCOUNT_CHECK_MS);
        });
    };
    const app = buildHttpGatewayServer({
      publicOrigin: configuration.publicOrigin,
      closedAccount: {
        signIn: new DeviceSignInService({
          scope: { ownerId: configuration.ownerId, agentId: configuration.agentId },
          store: repository.pairedDevices(),
          publicOrigin: new URL(configuration.publicOrigin),
          setupCodes: new FileSetupCodeSource(configuration.stateRoot),
          now: () => new Date(clock.now()),
          account,
        }),
        appleAppIds: () => {
          const apple = configuration.runPolicy?.applePush;
          return apple ? apple.topics.map((topic) => `${apple.teamId}.${topic}`) : [];
        },
      },
    });
    listener = httpListener(
      app,
      http.listenSocketPath === undefined
        ? { host: http.listenHost, port: http.listenPort }
        : { path: http.listenSocketPath },
    );
    const listenAddress = await listener.listen();
    checkAgain();
    report("service.ready", { mode: "account-closed" });
    return { listenAddress, stop };
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}
