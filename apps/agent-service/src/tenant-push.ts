import path from "node:path";
import {
  type AgentId,
  type OwnerId,
  type ProactiveSealPort,
  type ProactiveStorePort,
  type ProductAuthorityFence,
  ThreadCommandService,
} from "@himawari-agent/application";
import {
  APPLE_PUSH_SECRET_PURPOSE,
  createApplePushSender,
  readRestrictedPrivateKeyPem,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import type { MacPlacement } from "./mac-placement.js";
import { ProductionApplePush } from "./production-apple-push.js";
import type { ProductionOwnMailSending } from "./production-own-mail-sending.js";
import { ProductionOwnerNotices } from "./production-owner-notices.js";
import type { ProductionPerceptionExtraction } from "./production-perception-extraction.js";
import type { ProductionPhone } from "./production-phone.js";
import type { ProductionProactive } from "./production-proactive.js";
import type { ProductionPushOutbox, PushPresence } from "./production-push-outbox.js";
import type { ProductionRealEval, RealEvalSampleExpiry } from "./production-real-eval.js";
import type { ProductionReminderInbox } from "./production-reminder-inbox.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { createPushOutbox } from "./tenant-push-outbox.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { hostModelSources } from "./tenant-runtime-support.js";

export interface PushNeeds {
  readonly subthreads: ProductionSubthreads;
  readonly phone: ProductionPhone | null;
  readonly macPlacement: MacPlacement;
  readonly pushPresence: PushPresence;
  readonly reminderInbox: ProductionReminderInbox;
  readonly proactive: ProductionProactive | undefined;
  readonly proactiveStore: ProactiveStorePort | undefined;
  readonly proactiveSeal: ProactiveSealPort | undefined;
  readonly proactiveScope: { ownerId: OwnerId; agentId: AgentId };
  readonly authority: ProductAuthorityFence;
  readonly ownMailSending: ProductionOwnMailSending | undefined;
  readonly realEval: ProductionRealEval | RealEvalSampleExpiry;
  readonly perceptionExtraction: ProductionPerceptionExtraction | undefined;
}

export async function startPush(
  tenant: TenantContext,
  {
    subthreads,
    phone,
    macPlacement,
    pushPresence,
    reminderInbox,
    proactive,
    proactiveStore,
    proactiveSeal,
    proactiveScope,
    authority,
    ownMailSending,
    realEval,
    perceptionExtraction,
  }: PushNeeds,
) {
  const {
    configuration,
    repository,
    payloads,
    protector,
    errorOutput,
    clock,
    parts,
    lifecycle,
    ownerTimeZone,
    authorityLifecycle,
  } = tenant;
  let applePushSender: ReturnType<typeof createApplePushSender> | undefined;
  let applePush: ProductionApplePush | undefined;
  let pushOutbox: ProductionPushOutbox | undefined;
  const ownerNotices = new ProductionOwnerNotices({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    stateRoot: configuration.stateRoot,
    threads: repository.threadRepository(),
    commands: new ThreadCommandService({
      repository: repository.threadRepository(),
      clock: { now: () => clock.now() },
      authority: () => authorityLifecycle.authorityFence(),
    }),
    payloads,
    protector,
    clock: { now: () => clock.now() },
    locale: async () =>
      (
        await repository.ownerPreferences().read({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
        })
      ).locale ?? "zh-CN",
    timeZone: ownerTimeZone,
    onUnreadable: (noticeId) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owner-notice.unreadable",
        noticeId,
      }),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owner-notice.not_posted",
        code: stableErrorCode(error),
      }),
  });
  if (configuration.runPolicy?.applePush) {
    const pushRepository = repository;
    const messageUrgency = async (messageId: string) =>
      (
        await pushRepository.inbox().readUrgency({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          messageIds: [messageId],
        })
      )[messageId];
    const pushSources = hostModelSources(configuration);
    const readPlain = async (ref: string) => {
      const payload = await payloads.get(ref);
      if (!payload || payload.contentType !== "text/plain") return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await protector.unprotect({
          ownerId: configuration.ownerId,
          agentId: configuration.agentId,
          payload,
        }),
      );
    };
    const threadTitle = async (threadId: string) => {
      const thread = await pushRepository
        .threadRepository()
        .read(
          configuration.ownerId,
          configuration.agentId,
          threadId as Parameters<ReturnType<typeof pushRepository.threadRepository>["read"]>[2],
        );
      if (!thread || thread.status !== "active") return null;
      const title = thread.titleRef ? await readPlain(thread.titleRef) : undefined;
      return { title: title?.trim() || null };
    };
    const applePushConfiguration = configuration.runPolicy?.applePush;
    const applePushSecret = applePushConfiguration
      ? configuration.secretReferences.find(
          ({ ref, purpose }) =>
            ref === applePushConfiguration.secretRef && purpose === APPLE_PUSH_SECRET_PURPOSE,
        )
      : undefined;
    if (applePushConfiguration && applePushSecret) {
      applePushSender = createApplePushSender({
        teamId: applePushConfiguration.teamId,
        keyId: applePushConfiguration.keyId,
        signingKey:
          process.platform === "darwin"
            ? await pushSources.keys.resolve(applePushSecret.ref, applePushSecret.version)
            : await readRestrictedPrivateKeyPem(
                path.join(configuration.stateRoot, "secrets"),
                applePushSecret.ref,
                applePushSecret.version,
              ),
        requestTimeoutSeconds: applePushConfiguration.requestTimeoutSeconds,
      });
      const pushDelivered = (outcome: {
        readonly pushType: string;
        readonly kind: string;
        readonly code?: string;
      }) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "apple-push.delivery",
          pushType: outcome.pushType,
          outcome: outcome.kind,
          ...(outcome.code ? { code: outcome.code } : {}),
        });
      applePush = new ProductionApplePush({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        messageUrgency,
        store: pushRepository.applePush(),
        sender: applePushSender,
        configuration: () => applePushConfiguration,
        threadTitle,
        backgroundWork: async () => {
          if (!subthreads) return { matters: [] };
          return subthreads.backgroundWork();
        },
        phoneRequests: parts.phoneRequests,
        keepNotice: (notice) => ownerNotices.keep(notice),
        now: () => clock.now(),
        onDelivery: pushDelivered,
        onFailure: (error) =>
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "apple-push.failed",
            code: stableErrorCode(error),
          }),
      });
      phone?.showOnLockScreens({
        store: pushRepository.applePush(),
        sender: applePushSender,
        configuration: () => applePushConfiguration,
        onDelivery: (outcome) => pushDelivered({ pushType: "liveactivity", ...outcome }),
      });
    }
    const outbox = createPushOutbox(tenant, {
      macPlacement,
      messageUrgency,
      pushRepository,
      pushPresence,
      reminderInbox,
      readPlain,
      proactive,
      proactiveStore,
      proactiveSeal,
      proactiveScope,
      authority,
      threadTitle,
      applePush,
    });
    pushOutbox = outbox;
  }
  parts.applePush = applePush;
  proactive?.start();
  lifecycle.register({ name: "proactive", close: () => proactive?.stop() });
  ownMailSending?.start();
  lifecycle.register({ name: "own-mail-sending", close: () => ownMailSending?.stop() });
  realEval?.start();
  lifecycle.register({ name: "real-eval", close: () => realEval?.stop() });
  perceptionExtraction?.start();
  lifecycle.register({
    name: "perception-extraction",
    close: () => perceptionExtraction?.stop(),
  });
  lifecycle.register({ name: "apple-push-sender", close: () => applePushSender?.close() });
  lifecycle.register({ name: "push-outbox", close: () => pushOutbox?.stop() });
  lifecycle.register({ name: "owner-notices", close: () => ownerNotices.stop() });
  return { applePush, pushOutbox, ownerNotices };
}
