import { createHash } from "node:crypto";
import {
  APPLE_PUSH_CONFIGURATION_DEFAULTS,
  type ApplePushConfiguration,
  type PushLanding,
  type PushLocale,
} from "@himawari-agent/application";
import { createDeviceId, createSessionId } from "@himawari-agent/domain";
import {
  openQualifiedDatabase,
  type SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { createApplePushSender } from "@himawari-agent/platform-node";
import {
  ProductionApplePush,
  type ProductionApplePushOptions,
} from "../../apps/agent-service/src/production-apple-push.ts";
import { type ApnsStub, type ApnsStubRequest, startApnsStub } from "./apns-stub.ts";

const TOPIC = "win.siyi.himawari";
const hex = (seed: string) => createHash("sha256").update(seed).digest("hex");

export interface ApnsAlert {
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly badge: number | undefined;
  readonly kind: string;
  readonly tag: string;
  readonly landing: PushLanding;
  readonly interruptionLevel: string;
}

export interface ApnsCompanion {
  readonly apns: ApnsStub;
  readonly applePush: ProductionApplePush;
  readonly configuration: ApplePushConfiguration;
  pairIphone(deviceId: string, locale?: PushLocale): Promise<string>;
  alerts(): ApnsAlert[];
  badgeOnly(): ApnsStubRequest[];
  close(): Promise<void>;
}

export async function startApnsCompanion(input: {
  readonly repository: SqliteProductStateRepository;
  readonly databaseFile: string;
  readonly ownerId: ProductionApplePushOptions["ownerId"];
  readonly agentId: ProductionApplePushOptions["agentId"];
  readonly now: () => string;
  readonly publicOrigin: string;
  readonly threadTitle?: ProductionApplePushOptions["threadTitle"];
  readonly messageUrgency?: ProductionApplePushOptions["messageUrgency"];
  readonly onFailure: (error: unknown) => void;
}): Promise<ApnsCompanion> {
  const apns = await startApnsStub();
  const configuration: ApplePushConfiguration = {
    teamId: "TEAM123456",
    keyId: "KEY1234567",
    secretRef: "apple-push-key",
    topics: [TOPIC],
    environments: ["development", "production"],
    ...APPLE_PUSH_CONFIGURATION_DEFAULTS,
  };
  const sender = createApplePushSender({
    teamId: configuration.teamId,
    keyId: configuration.keyId,
    signingKey: apns.signingKeyPem,
    requestTimeoutSeconds: configuration.requestTimeoutSeconds,
    origins: apns.origins,
    now: () => Date.parse(input.now()),
  });
  const scope = { ownerId: input.ownerId, agentId: input.agentId };
  const store = input.repository.applePush();
  const applePush = new ProductionApplePush({
    ...scope,
    store,
    sender,
    configuration: () => configuration,
    threadTitle: input.threadTitle ?? (async () => ({ title: null })),
    keepNotice: async ({ kind, occurrence }) => ({
      to: "message",
      messageId: `message:notice:${kind}:${occurrence}`,
    }),
    ...(input.messageUrgency ? { messageUrgency: input.messageUrgency } : {}),
    now: input.now,
    onFailure: input.onFailure,
  });
  let session: { deviceId: string; sessionId: string } | undefined;
  const signIn = async () => {
    if (session) return session;
    const sessions = input.repository.sessionDeviceState();
    const at = input.now();
    const device = await sessions.saveDevice(
      {
        id: createDeviceId("device:apns-companion"),
        ownerId: input.ownerId,
        label: "Phone",
        status: "active",
        firstSeenAt: at,
        lastSeenAt: at,
      },
      null,
    );
    const saved = await sessions.saveSession(
      {
        id: createSessionId("session:apns-companion"),
        ownerId: input.ownerId,
        deviceId: device.id,
        authenticationRef: `sha256:${hex("apns-companion")}`,
        status: "active",
        firstAuthenticatedAt: at,
        lastActiveAt: at,
        recentAuthenticatedAt: at,
        revokedAt: null,
      },
      null,
    );
    session = { deviceId: device.id, sessionId: saved.id };
    return session;
  };
  return {
    apns,
    applePush,
    configuration,
    async pairIphone(deviceId, locale = "zh-CN") {
      const signedIn = await signIn();
      const at = input.now();
      const database = openQualifiedDatabase(input.databaseFile);
      try {
        database
          .prepare(
            `INSERT INTO paired_devices (
              id, owner_id, agent_id, revision, kind, name, release_channel, device_public_key,
              confirm_public_key, status, supported_actions, web_device_id, web_session_id,
              paired_at, confirmed_at, revoked_at, last_seen_at, companion_of
            ) VALUES (?, ?, ?, 1, 'iphone', ?, 'direct', ?, ?, 'active', '[]', ?, ?, ?, ?, NULL, NULL, NULL)`,
          )
          .run(
            deviceId,
            input.ownerId,
            input.agentId,
            deviceId,
            `device-key-${deviceId}`,
            `confirm-key-${deviceId}`,
            signedIn.deviceId,
            signedIn.sessionId,
            at,
            at,
          );
      } finally {
        database.close();
      }
      const token = hex(`${deviceId}:alert`);
      await store.saveRegistration({
        ...scope,
        id: `apn_${hex(deviceId).slice(0, 22)}`,
        deviceId,
        pushType: "alert",
        activityRef: "",
        token,
        environment: "development",
        topic: TOPIC,
        locale,
        activityLimit: configuration.liveActivityRegistrationsPerDevice,
        now: at,
      });
      return token;
    },
    alerts() {
      return apns.ofType("alert").map(({ token, json }) => {
        const aps = json["aps"] as {
          alert: { title: string; body: string };
          badge?: number;
          "interruption-level": string;
        };
        const himawari = json["himawari"] as { kind: string; tag: string; landing: PushLanding };
        return {
          token,
          title: aps.alert.title,
          body: aps.alert.body,
          badge: aps.badge,
          kind: himawari.kind,
          tag: himawari.tag,
          landing: himawari.landing,
          interruptionLevel: aps["interruption-level"],
        };
      });
    },
    badgeOnly: () => apns.badgeOnly(),
    async close() {
      sender.close();
      await apns.close();
    },
  };
}
