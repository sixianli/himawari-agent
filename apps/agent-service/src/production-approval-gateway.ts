import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  AgentGatewayV2Service,
  ApplicationPortError,
  type ApprovalDisplayOrigin,
  type ApprovalRequest,
  ApprovalService,
  type AuthorityFence,
  type ClockPort,
  type GatewayV2AccessPolicyPort,
  GovernanceGatewayV2ControlPlane,
  GovernanceGatewayV2ReadModel,
  GrantService,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  type RecentAuthenticationGuardPort,
  storedChangeAfter,
  type ThreadCreateInput,
} from "@himawari-agent/application";

type ProductAuthorityFence = ThreadCreateInput["authority"];

import type { SqliteProductStateRepository } from "@himawari-agent/persistence-sqlite";
import { OwnerAllowances } from "./owner-allowances.js";
import {
  PRODUCTION_ACTION_OPERATIONS,
  type ProductionActionControl,
} from "./production-action-control.js";
import {
  PRODUCTION_APP_REPORT_OPERATIONS,
  type ProductionAppReportControl,
} from "./production-app-report-control.js";
import {
  PRODUCTION_CHAT_DELETION_OPERATIONS,
  type ProductionChatDeletionControl,
} from "./production-chat-deletion-control.js";
import {
  PRODUCTION_DATA_EXPORT_OPERATIONS,
  type ProductionDataExportControl,
} from "./production-data-export.js";
import {
  PRODUCTION_DECISION_EMAIL_OPERATIONS,
  type ProductionDecisionEmail,
} from "./production-decision-email.js";
import {
  PRODUCTION_DEVELOPER_OPERATIONS,
  type ProductionDeveloperControl,
} from "./production-developer-control.js";
import {
  PRODUCTION_DEVICE_OPERATIONS,
  type ProductionDeviceControl,
} from "./production-device-control.js";
import {
  PRODUCTION_FILES_OPERATIONS,
  type ProductionFilesControl,
} from "./production-files-control.js";
import { PRODUCTION_HOME_OPERATIONS, type ProductionHomeControl } from "./production-home.js";
import {
  PRODUCTION_LOGIN_DEVICE_OPERATIONS,
  type ProductionLoginDevicesControl,
} from "./production-login-devices-control.js";
import {
  PRODUCTION_MAILBOX_OPERATIONS,
  type ProductionMailboxControl,
} from "./production-mailbox-control.js";
import {
  PRODUCTION_MCP_CONNECTION_OPERATIONS,
  type ProductionMcpConnectionsControl,
} from "./production-mcp-connections-control.js";
import {
  PRODUCTION_MEMORY_OPERATIONS,
  type ProductionMemoryControl,
} from "./production-memory-control.js";
import {
  PRODUCTION_MEMORY_SEARCH_OPERATIONS,
  type ProductionMemorySearch,
} from "./production-memory-search.js";
import {
  PRODUCTION_OWED_OPERATIONS,
  type ProductionOwedControl,
} from "./production-owed-control.js";
import {
  PRODUCTION_OWNER_PREFERENCE_OPERATIONS,
  type ProductionOwnerPreferencesControl,
} from "./production-owner-preferences-control.js";
import {
  PRODUCTION_PERCEPTION_OPERATIONS,
  type ProductionPerceptionControl,
} from "./production-perception-control.js";
import {
  PRODUCTION_PHONE_OPERATIONS,
  type ProductionPhoneControl,
} from "./production-phone-control.js";
import {
  PRODUCTION_PROACTIVE_OPERATIONS,
  type ProductionProactive,
} from "./production-proactive.js";
import {
  PRODUCTION_PROJECT_OPERATIONS,
  type ProductionProjectsControl,
} from "./production-projects-control.js";
import {
  PRODUCTION_QUIET_HOURS_OPERATIONS,
  type ProductionQuietHoursControl,
} from "./production-quiet-hours-control.js";
import { PRODUCTION_SEARCH_OPERATIONS, type ProductionSearchControl } from "./production-search.js";
import {
  PRODUCTION_SENSITIVE_INTERCEPTION_OPERATIONS,
  type ProductionSensitiveInterceptionsControl,
} from "./production-sensitive-interceptions-control.js";
import {
  PRODUCTION_SERVER_STATUS_OPERATIONS,
  type ProductionServerStatusControl,
} from "./production-server-status-control.js";
import {
  PRODUCTION_SKILL_OPERATIONS,
  type ProductionSkillControl,
} from "./production-skill-control.js";
import {
  PRODUCTION_SOUL_OPERATIONS,
  type ProductionSoulControl,
} from "./production-soul-control.js";
import {
  PRODUCTION_SPOKEN_DECISION_OPERATIONS,
  type ProductionSpokenDecisions,
} from "./production-spoken-decisions.js";
import {
  PRODUCTION_TIMER_OPERATIONS,
  type ProductionTimerControl,
} from "./production-timer-control.js";
import {
  PRODUCTION_WAITING_OPERATIONS,
  type ProductionWaitingControl,
} from "./production-waiting.js";
import {
  PRODUCTION_WEB_PUSH_OPERATIONS,
  type ProductionWebPushControl,
} from "./production-web-push-control.js";
import { PublicSearchAuthorization } from "./public-search-authorization.js";

export const PRODUCTION_APPROVAL_OPERATIONS = Object.freeze([
  "approval.list",
  "approval.detail",
  "approval.respond",
  "approval.allowance.set",
  "approval.allowance.days.set",
  "approval.allowance.revoke",
  "search.authorization.read",
  "search.authorization.set",
] as const);

const LOOK_ANYWAY_MILLISECONDS = 30_000;
const BETWEEN_LOOKS_MILLISECONDS = 100;
const BETWEEN_MEMORY_LOOKS_MILLISECONDS = 1_000;

export function createProductionApprovalGateway(options: {
  readonly configuration: Pick<ProductConfiguration, "ownerId" | "agentId"> &
    Partial<Pick<ProductConfiguration, "modelDescriptors" | "runPolicy">>;
  readonly executionAuthority?: () => AuthorityFence;
  readonly repository: SqliteProductStateRepository;
  readonly access: GatewayV2AccessPolicyPort;
  readonly recentAuthentication: RecentAuthenticationGuardPort;
  readonly clock: ClockPort;
  readonly authority: () => ProductAuthorityFence;
  readonly memoryControl?: ProductionMemoryControl;
  readonly webPushControl?: ProductionWebPushControl;
  readonly proactiveControl?: Pick<ProductionProactive, "query" | "execute">;
  readonly decisionEmailControl?: Pick<ProductionDecisionEmail, "query">;
  readonly ownerPreferencesControl?: ProductionOwnerPreferencesControl;
  readonly quietHoursControl?: ProductionQuietHoursControl;
  readonly sensitiveInterceptionsControl?: ProductionSensitiveInterceptionsControl;
  readonly serverStatusControl?: ProductionServerStatusControl;
  readonly developerControl?: Pick<ProductionDeveloperControl, "query">;
  readonly appReportControl?: Pick<ProductionAppReportControl, "execute">;
  readonly deviceControl?: Pick<ProductionDeviceControl, "query" | "execute">;
  readonly homeControl?: Pick<ProductionHomeControl, "query">;
  readonly waitingControl?: Pick<ProductionWaitingControl, "query" | "revision">;
  readonly searchControl?: Pick<ProductionSearchControl, "query">;
  readonly memorySearchControl?: Pick<ProductionMemorySearch, "query">;
  readonly dataExportControl?: ProductionDataExportControl;
  readonly chatDeletionControl?: ProductionChatDeletionControl;
  readonly filesControl?: ProductionFilesControl;
  readonly projectsControl?: ProductionProjectsControl;
  readonly loginDevicesControl?: ProductionLoginDevicesControl;
  readonly mcpConnectionsControl?: ProductionMcpConnectionsControl;
  readonly perceptionControl?: Pick<ProductionPerceptionControl, "query" | "execute">;
  readonly timerControl?: Pick<ProductionTimerControl, "query" | "execute">;
  readonly mailboxControl?: Pick<ProductionMailboxControl, "query" | "execute">;
  readonly phoneControl?: Pick<ProductionPhoneControl, "query" | "execute">;
  readonly actionControl?: Pick<ProductionActionControl, "query" | "execute">;
  readonly skillControl?: Pick<ProductionSkillControl, "query" | "execute">;
  readonly owedControl?: Pick<ProductionOwedControl, "query" | "execute">;
  readonly soulControl?: Pick<ProductionSoulControl, "query" | "execute">;
  readonly spokenControl?: Pick<ProductionSpokenDecisions, "query" | "execute">;
  readonly onApprovalResolved?: (approval: ApprovalRequest) => Promise<void>;
  readonly approvalOrigin?: (threadId: string) => Promise<ApprovalDisplayOrigin | null>;
  readonly approvalChatApp?: (runId: string) => Promise<string | null>;
}) {
  const { ownerId, agentId } = options.configuration;
  const { repository, clock } = options;
  const authorization = repository.authorizationStore();
  const searchAuthorization = new PublicSearchAuthorization({
    configuration: options.configuration,
    repository,
    clock,
    ids: { next: (scope) => `${scope}:${randomUUID()}` },
  });
  const unsupported = async (): Promise<never> => {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "Gateway operation is not installed",
    );
  };
  const reads = new GovernanceGatewayV2ReadModel({
    ownerId,
    agentId,
    ...(options.approvalOrigin ? { approvalOrigin: options.approvalOrigin } : {}),
    ...(options.approvalChatApp ? { approvalChatApp: options.approvalChatApp } : {}),
    authorization,
    clock,
    delegate: {
      query: (query, context) => {
        if (query.type.startsWith("phone.") && options.phoneControl)
          return options.phoneControl.query(query);
        if (query.type.startsWith("login.") && options.loginDevicesControl)
          return options.loginDevicesControl.query(query, context);
        if (query.type.startsWith("mcp.") && options.mcpConnectionsControl)
          return options.mcpConnectionsControl.query(query, context);
        if (query.type.startsWith("waiting.") && options.waitingControl)
          return options.waitingControl.query(query);
        if (
          (query.type === "decision.spoken.read" || query.type === "decision.stats.read") &&
          options.spokenControl
        )
          return options.spokenControl.query(query);
        if (query.type === "home.read" && options.homeControl)
          return options.homeControl.query(query);
        if (query.type === "search.ask.read" && options.searchControl)
          return options.searchControl.query(query);
        if (query.type === "memory.search.read" && options.memorySearchControl)
          return options.memorySearchControl.query(query);
        if (
          (query.type.startsWith("memory.") || query.type.startsWith("decision.chain.")) &&
          options.memoryControl
        )
          return options.memoryControl.query(query);
        if (query.type.startsWith("push.") && options.webPushControl)
          return options.webPushControl.query(query);
        if (query.type === "decision.email.read" && options.decisionEmailControl)
          return options.decisionEmailControl.query(query);
        if (query.type.startsWith("proactive.") && options.proactiveControl)
          return options.proactiveControl.query(query);
        if (query.type.startsWith("quiet_hours.") && options.quietHoursControl)
          return options.quietHoursControl.query(query);
        if (query.type.startsWith("owner.preferences.") && options.ownerPreferencesControl)
          return options.ownerPreferencesControl.query(query);
        if (
          query.type.startsWith("sensitive.interceptions.") &&
          options.sensitiveInterceptionsControl
        )
          return options.sensitiveInterceptionsControl.query(query);
        if (query.type.startsWith("server.status.") && options.serverStatusControl)
          return options.serverStatusControl.query(query);
        if (query.type.startsWith("developer.") && options.developerControl)
          return options.developerControl.query(query);
        if (query.type.startsWith("data.export.") && options.dataExportControl)
          return options.dataExportControl.query(query);
        if (query.type.startsWith("chat.deletion.") && options.chatDeletionControl)
          return options.chatDeletionControl.query(query);
        if (query.type.startsWith("files.") && options.filesControl)
          return options.filesControl.query(query, context);
        if (query.type.startsWith("device.") && options.deviceControl)
          return options.deviceControl.query(query);
        if (query.type.startsWith("perception.") && options.perceptionControl)
          return options.perceptionControl.query(query);
        if (query.type.startsWith("timers.") && options.timerControl)
          return options.timerControl.query(query);
        if (query.type.startsWith("mailbox.") && options.mailboxControl)
          return options.mailboxControl.query(query);
        if (query.type.startsWith("actions.") && options.actionControl)
          return options.actionControl.query(query, context?.authentication);
        if (query.type.startsWith("skills.") && options.skillControl)
          return options.skillControl.query(query);
        if (query.type === "owed.read" && options.owedControl)
          return options.owedControl.query(query);
        if (query.type.startsWith("soul.") && options.soulControl)
          return options.soulControl.query(query);
        if (query.type.startsWith("projects.") && options.projectsControl)
          return options.projectsControl.query(query, context);
        return searchAuthorization.query(query);
      },
      async *subscribe({ authentication, signal }) {
        let previous: string | undefined;
        const changes = repository.storedChanges();
        let memory:
          | {
              readonly revisions: readonly unknown[];
              readonly at: number;
              readonly version: number;
            }
          | undefined;
        while (!signal?.aborted) {
          const version = changes.version();
          const authority = options.authority();
          const decision = await options.access.authorize({
            authentication,
            message: {
              schemaVersion: "gateway.v2",
              kind: "query",
              type: "approval.list",
              messageId: "approval-subscription",
              correlationId: "approval-subscription",
              causationId: null,
              dataClassification: "private",
              risk: "low",
              authorizationRef: null,
              scope: { ownerId, agentId },
              authority,
              actor: { actorType: "owner", actorId: authentication.subjectId },
              payload: { status: null, afterCursor: null, limit: 100 },
            },
          });
          if (authentication.ownerId !== ownerId || !decision.allowed) {
            throw new ApplicationPortError(
              PORT_ERROR_CODES.NOT_AUTHORITATIVE,
              "Approval subscription is no longer authorized",
            );
          }
          const approvals = await authorization.approvalChangeMarker(ownerId, agentId);
          const now = clock.now();
          if (
            memory === undefined ||
            (memory.version !== version &&
              performance.now() - memory.at >= BETWEEN_MEMORY_LOOKS_MILLISECONDS)
          )
            memory = {
              at: performance.now(),
              version,
              revisions: [
                await options.memoryControl?.revision(),
                await options.waitingControl?.revision(),
              ],
            };
          const seen = JSON.stringify([
            authority,
            await searchAuthorization.revision(),
            ...memory.revisions,
            approvals.count,
            approvals.revisionTotal,
            approvals.pending.map((approval) => [approval.id, now >= approval.expiresAt]),
          ]);
          if (signal?.aborted) return;
          if (seen !== previous) {
            previous = seen;
            yield {
              kind: "snapshot_required",
              scope: { ownerId, agentId },
              reason: "state_changed",
            };
          }
          const memoryLookDue =
            memory.version === version
              ? LOOK_ANYWAY_MILLISECONDS
              : memory.at + BETWEEN_MEMORY_LOOKS_MILLISECONDS - performance.now();
          const nextExpiry = approvals.pending
            .map(({ expiresAt }) => Date.parse(expiresAt) - Date.parse(now))
            .filter((remaining) => remaining > 0);
          await storedChangeAfter({
            changes,
            version,
            atMostMilliseconds: Math.max(
              1,
              Math.min(LOOK_ANYWAY_MILLISECONDS, memoryLookDue, ...nextExpiry),
            ),
            signal,
          });
          await wait(BETWEEN_LOOKS_MILLISECONDS, undefined, { ref: false });
        }
      },
    },
    dependencies: {
      trueResultRefForApproval: async (id) => {
        const approval = await authorization.getApproval(id);
        if (!approval || approval.ownerId !== ownerId || approval.agentId !== agentId) return null;
        const checkpoint = await repository
          .runCheckpointStore(ownerId, agentId, options.authority())
          .read(approval.runId);
        return checkpoint?.checkpoint.output?.kind === "assistant-answer"
          ? checkpoint.checkpoint.output.contentRef
          : null;
      },
    },
  });
  const controlPlane = new GovernanceGatewayV2ControlPlane({
    ...(options.onApprovalResolved ? { onApprovalResolved: options.onApprovalResolved } : {}),
    ownerId,
    agentId,
    authorization,
    clock,
    delegate: {
      execute: async ({ authentication, command }) => {
        if (
          !options.executionAuthority ||
          authentication.ownerId !== ownerId ||
          authentication.subjectId !== command.actor.actorId
        )
          return unsupported();
        const allowances = new OwnerAllowances({
          configuration: options.configuration,
          state: repository,
          store: authorization,
          authority: options.executionAuthority,
          clock,
        });
        if (allowances.handles(command)) return allowances.execute(command);
        if (command.type.startsWith("memory.") && options.memoryControl)
          return options.memoryControl.execute(command);
        if (command.type.startsWith("login.") && options.loginDevicesControl)
          return options.loginDevicesControl.execute({
            authentication,
            command,
          });
        if (command.type.startsWith("mcp.") && options.mcpConnectionsControl)
          return options.mcpConnectionsControl.execute({ authentication, command });
        if (command.type.startsWith("push.") && options.webPushControl)
          return options.webPushControl.execute(command);
        if (command.type.startsWith("proactive.") && options.proactiveControl)
          return options.proactiveControl.execute(command);
        if (command.type.startsWith("projects.") && options.projectsControl)
          return options.projectsControl.execute(command);
        if (command.type.startsWith("quiet_hours.") && options.quietHoursControl)
          return options.quietHoursControl.execute(command);
        if (command.type.startsWith("owner.preferences.") && options.ownerPreferencesControl)
          return options.ownerPreferencesControl.execute(command);
        if (command.type.startsWith("data.export.") && options.dataExportControl)
          return options.dataExportControl.execute(command);
        if (command.type.startsWith("chat.deletion.") && options.chatDeletionControl)
          return options.chatDeletionControl.execute(command);
        if (
          command.type.startsWith("sensitive.interceptions.") &&
          options.sensitiveInterceptionsControl
        )
          return options.sensitiveInterceptionsControl.execute(command);
        if (command.type.startsWith("device.") && options.deviceControl)
          return options.deviceControl.execute(authentication, command);
        if (command.type.startsWith("perception.") && options.perceptionControl)
          return options.perceptionControl.execute(command);
        if (command.type === "decision.spoken.rate" && options.spokenControl)
          return options.spokenControl.execute(command);
        if (command.type.startsWith("timers.") && options.timerControl)
          return options.timerControl.execute(command);
        if (command.type.startsWith("mailbox.") && options.mailboxControl)
          return options.mailboxControl.execute(command);
        if (command.type.startsWith("phone.") && options.phoneControl)
          return options.phoneControl.execute(command);
        if (command.type.startsWith("actions.") && options.actionControl)
          return options.actionControl.execute(command, authentication);
        if (command.type.startsWith("skills.") && options.skillControl)
          return options.skillControl.execute(command);
        if (command.type === "owed.change" && options.owedControl)
          return options.owedControl.execute(command);
        if (command.type.startsWith("soul.") && options.soulControl)
          return options.soulControl.execute(command);
        if (command.type.startsWith("app.") && options.appReportControl)
          return options.appReportControl.execute(command);
        return searchAuthorization.set(command, options.executionAuthority());
      },
    },
    receipts: repository.governanceMutationReceiptStore(),
    approvalService: new ApprovalService({ store: authorization, clock }),
    grantService: new GrantService({
      store: authorization,
      clock,
      ids: { next: (scope) => `${scope}:${randomUUID()}` },
    }),
    audit: repository.auditLedger(),
    recentAuthentication: options.recentAuthentication,
  });
  return new AgentGatewayV2Service({
    installedOperations: [
      ...PRODUCTION_APPROVAL_OPERATIONS,
      ...(options.memoryControl ? PRODUCTION_MEMORY_OPERATIONS : []),
      ...(options.webPushControl ? PRODUCTION_WEB_PUSH_OPERATIONS : []),
      ...(options.proactiveControl ? PRODUCTION_PROACTIVE_OPERATIONS : []),
      ...(options.decisionEmailControl ? PRODUCTION_DECISION_EMAIL_OPERATIONS : []),
      ...(options.ownerPreferencesControl ? PRODUCTION_OWNER_PREFERENCE_OPERATIONS : []),
      ...(options.quietHoursControl ? PRODUCTION_QUIET_HOURS_OPERATIONS : []),
      ...(options.sensitiveInterceptionsControl
        ? PRODUCTION_SENSITIVE_INTERCEPTION_OPERATIONS
        : []),
      ...(options.serverStatusControl ? PRODUCTION_SERVER_STATUS_OPERATIONS : []),
      ...(options.developerControl ? PRODUCTION_DEVELOPER_OPERATIONS : []),
      ...(options.appReportControl ? PRODUCTION_APP_REPORT_OPERATIONS : []),
      ...(options.deviceControl ? PRODUCTION_DEVICE_OPERATIONS : []),
      ...(options.homeControl ? PRODUCTION_HOME_OPERATIONS : []),
      ...(options.waitingControl ? PRODUCTION_WAITING_OPERATIONS : []),
      ...(options.searchControl ? PRODUCTION_SEARCH_OPERATIONS : []),
      ...(options.memorySearchControl ? PRODUCTION_MEMORY_SEARCH_OPERATIONS : []),
      ...(options.dataExportControl ? PRODUCTION_DATA_EXPORT_OPERATIONS : []),
      ...(options.chatDeletionControl ? PRODUCTION_CHAT_DELETION_OPERATIONS : []),
      ...(options.filesControl ? PRODUCTION_FILES_OPERATIONS : []),
      ...(options.projectsControl ? PRODUCTION_PROJECT_OPERATIONS : []),
      ...(options.loginDevicesControl ? PRODUCTION_LOGIN_DEVICE_OPERATIONS : []),
      ...(options.mcpConnectionsControl ? PRODUCTION_MCP_CONNECTION_OPERATIONS : []),
      ...(options.perceptionControl ? PRODUCTION_PERCEPTION_OPERATIONS : []),
      ...(options.timerControl ? PRODUCTION_TIMER_OPERATIONS : []),
      ...(options.mailboxControl ? PRODUCTION_MAILBOX_OPERATIONS : []),
      ...(options.phoneControl ? PRODUCTION_PHONE_OPERATIONS : []),
      ...(options.actionControl ? PRODUCTION_ACTION_OPERATIONS : []),
      ...(options.skillControl ? PRODUCTION_SKILL_OPERATIONS : []),
      ...(options.owedControl ? PRODUCTION_OWED_OPERATIONS : []),
      ...(options.soulControl ? PRODUCTION_SOUL_OPERATIONS : []),
      ...(options.spokenControl ? PRODUCTION_SPOKEN_DECISION_OPERATIONS : []),
    ],
    reads,
    controlPlane,
    access: {
      authorize: async (input) => {
        const fence = options.authority();
        if (
          input.message.authority.deploymentId !== fence.deploymentId ||
          input.message.authority.authorityEpoch !== fence.authorityEpoch ||
          input.message.authority.fencingToken !== fence.fencingToken
        )
          return { allowed: false, reasonCode: "GATEWAY_AUTHORITY_CHANGED" };
        return options.access.authorize(input);
      },
    },
  });
}
