import { execFile } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  fixedTimeZone,
  type GovernedApprovalRequest,
  type HostDirectoryGrant,
  type OutboundContentCheckRequest,
  ProductThreadGatewayAdapter,
  type ProjectStorePort,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type ThreadArtifact,
  ThreadCommandService,
  ThreadQueryService,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunId,
  createSessionId,
} from "@himawari-agent/domain";
import {
  type GatewayV2Command,
  type GatewayV2Query,
  gatewayV2MessageSchema,
  type ThreadGatewayMessage,
  type ThreadOnlineComputer,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  buildHttpGatewayServer,
  EnvelopePayloadProtector,
  type GithubApp,
  InMemoryDevelopmentSecretSource,
} from "@himawari-agent/platform-node";
import {
  PROJECT_REQUIREMENT_AFTER_REFUSAL,
  PROJECT_REQUIREMENT_USER_WORDS,
} from "@himawari-agent/prompt-catalog";
import type { ModelResponse, PiModelBinding } from "@himawari-agent/runtime-pi";
import {
  type GithubAccess,
  type ProjectLine,
  UserComputerError,
} from "@himawari-agent/runtime-sandbox/computers";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.ts";
import { OwnerScopeAuthorization } from "../../apps/agent-service/src/owner-scope-authorization.ts";
import { ProductionAcceptance } from "../../apps/agent-service/src/production-acceptance.ts";
import { createProductionApprovalGateway } from "../../apps/agent-service/src/production-approval-gateway.ts";
import { ProductionBrowserFiles } from "../../apps/agent-service/src/production-browser-files.ts";
import { createProductionComputerTools } from "../../apps/agent-service/src/production-computer-tools.ts";
import { agreedOrReviewed } from "../../apps/agent-service/src/production-egress-review.ts";
import { ProductionFileChanges } from "../../apps/agent-service/src/production-file-changes.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import {
  InboxLoop,
  ProductionInboxWorker,
} from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProjectLineFiles } from "../../apps/agent-service/src/production-line-files.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionMessageOptions } from "../../apps/agent-service/src/production-message-options.ts";
import { messageProjectsReader } from "../../apps/agent-service/src/production-message-projects.ts";
import { ModelAllowance } from "../../apps/agent-service/src/production-model-allowance.ts";
import { movedWordsReader } from "../../apps/agent-service/src/production-moved-words.ts";
import {
  ONLINE_CAPABILITY_REF,
  ProductionOnlineWork,
} from "../../apps/agent-service/src/production-online-work.ts";
import { onlineWorkspace } from "../../apps/agent-service/src/production-online-workspace.ts";
import {
  ProductionOwnerMessages,
  registerOwnerMessageSource,
} from "../../apps/agent-service/src/production-owner-messages.ts";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
import { ProductionProjectFiles } from "../../apps/agent-service/src/production-project-files.ts";
import {
  githubAccessOf,
  ProjectGithub,
} from "../../apps/agent-service/src/production-project-github.ts";
import { serveProjectModelRelay } from "../../apps/agent-service/src/production-project-model-relay.ts";
import { ProjectRepository } from "../../apps/agent-service/src/production-project-repository.ts";
import {
  PROJECT_CAPABILITY_REF,
  ProductionProjectWork,
  type ProjectApproval,
} from "../../apps/agent-service/src/production-project-work.ts";
import { ProductionProjects } from "../../apps/agent-service/src/production-projects.ts";
import { ProductionProjectsControl } from "../../apps/agent-service/src/production-projects-control.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { ProductionRuntimeTools } from "../../apps/agent-service/src/production-runtime-tools.ts";
import {
  cancelSubthreadRuns,
  ProductionSubthreads,
} from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { productionToolActionRegistry } from "../../apps/agent-service/src/production-tool-actions.ts";
import { PushPresence } from "../../apps/agent-service/src/production-push-outbox.ts";
import { outboundContentGate } from "../../apps/agent-service/test/outbound-content.fixture.ts";
import { runtimeToolFixture } from "../../apps/agent-service/test/runtime-tools.fixture.ts";
import {
  createScriptedModelFixture,
  type ScriptedReply,
} from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import { openEgressAuthority } from "../../packages/runtime-sandbox/src/user-computer/egress-authority.ts";
import type { EgressTrafficLog } from "../../packages/runtime-sandbox/src/user-computer/egress-traffic.ts";
import { projectRelay } from "../../packages/runtime-sandbox/src/user-computer/project-relay.ts";
import {
  openReviewedEgress,
  type ReviewedEgress,
} from "../../packages/runtime-sandbox/src/user-computer/reviewed-egress.ts";
import { trafficLogClosedAfterTest } from "../../packages/runtime-sandbox/test/traffic-log.ts";
import { answerApproval } from "./answer-approval.ts";
import { localFileComputer } from "./local-file-computer.ts";
import {
  LocalProjects,
  listeningPort,
  localComputers,
  prepareLocalComputer,
} from "./local-project-computers.ts";

const ownerId = createOwnerId("owner-projects");
const agentId = createAgentId("agent-projects");
const deploymentId = createDeploymentId("deployment-projects");
const leaseId = createAuthorityLeaseId("lease-projects");
const scope = { ownerId, agentId };
const fence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId, fencingToken: 1 };
const now = () => new Date().toISOString();
const message = (body: object, actorId: string) =>
  gatewayV2MessageSchema.parse({
    schemaVersion: "gateway.v2",
    messageId: "message-1",
    correlationId: "correlation-1",
    causationId: null,
    dataClassification: "private",
    risk: "low",
    actor: { actorType: "owner", actorId },
    authority: { deploymentId, authorityEpoch: 1, fencingToken: 1 },
    scope,
    ...body,
  });
const signedIn = (subjectId: string) => ({
  ownerId: subjectId,
  subjectId,
  deviceId: "device-projects",
  authenticatedAt: now(),
  authenticationRef: "session-projects",
});
const CHAT_ANSWERS = 200;
const PROJECT_MODEL = "magpie:project-model";
const GRANT = { id: "grant-work", displayPath: "/srv/work" } as HostDirectoryGrant;
export const REAL_KEY = "the-real-model-key";

export interface AskedModel {
  readonly key: string | undefined;
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
}

export type ModelAnswer =
  | { readonly text: string }
  | { readonly run: string }
  | { readonly tool: string; readonly arguments: Readonly<Record<string, unknown>> }
  | { readonly heartbeat: string }
  | { status: number; body?: object };

export interface ProjectLineBench {
  readonly asked: AskedModel[];
  readonly checks: AskedModel[];
  answer: (asked: AskedModel, count: number) => ModelAnswer | Promise<ModelAnswer>;
  check: (asked: AskedModel, count: number) => ModelAnswer | Promise<ModelAnswer>;
  answeredBy: { readonly model: string; readonly price: number } | null;
  quotas: readonly object[];
  noRoom: boolean;
  wake(): void;
  open(input: Record<string, unknown>): Promise<string>;
  manage(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  send(text: string, doneWhen?: readonly string[]): Promise<unknown>;
  readonly approvals: readonly ProjectApproval[];
  onlineCall(args?: Record<string, unknown>, runId?: string): Promise<RuntimeToolInvocation>;
  use(
    invocation: RuntimeToolInvocation,
    options?: { readonly tellFirst: boolean },
  ): Promise<RuntimeToolExecutionResult>;
  online(args?: Record<string, unknown>): Promise<string>;
  cards(): Promise<readonly GovernedApprovalRequest[]>;
  answerCard(card: GovernedApprovalRequest, decision: "approved" | "denied"): Promise<void>;
  heldRun(): Promise<string>;
  attach(runId: string, name: string, bytes: Uint8Array): Promise<void>;
  carries: (sent: OutboundContentCheckRequest) => boolean;
  leavesSomething: (url: string) => boolean;
  readonly judged: readonly OutboundContentCheckRequest[];
  readonly projects: LocalProjects;
  maySubmit(computer: string, url: string): Promise<boolean>;
  record(threadId: string): Promise<ThreadOnlineComputer | undefined>;
  readonly workspace: string;
  putInWorkspace(file: string, content: string | Uint8Array): Promise<void>;
  artifacts(): Promise<readonly ThreadArtifact[]>;
  handedBack(runIds: readonly string[]): Promise<readonly string[]>;
  acceptance(): ProductionAcceptance;
  budgetOf(threadId: string): ReturnType<ProjectStorePort["readBudget"]>;
  talkToMain(said?: string): Promise<string>;
  talkIn(threadId: string, said: string): Promise<string>;
  inMain(
    said: string,
    args: Record<string, unknown>,
  ): Promise<{ readonly value: unknown; readonly closingWords?: string }>;
  inRun(
    runId: string,
    args: Record<string, unknown>,
  ): Promise<{ readonly value: unknown; readonly closingWords?: string }>;
  asCoordinator(project: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  coordinatorOf(project: string): string | undefined;
  hear(repository: string, signedWith?: string): Promise<number>;
  githubAccess(line: ProjectLine): Promise<GithubAccess | null>;
  ask(type: string, payload: object, ownerId?: string): Promise<Readonly<Record<string, unknown>>>;
  tell(type: string, payload: object): Promise<void>;
  stop(threadId: string): Promise<unknown>;
  git(threadId: string, ...args: string[]): Promise<string>;
  restart(kind: "handover" | "plain"): Promise<void>;
  query<Row>(sql: string, ...parameters: unknown[]): Row[];
  messageProjects(): Promise<ReadonlyMap<string, readonly string[]>>;
  mainMessages(): Promise<string>;
  ownerLooks(looking: boolean): void;
  tap(threadId: string, label: string): Promise<void>;
  shownIn(
    threadId: string,
    afterSequence?: number,
    limit?: number,
  ): Promise<{
    readonly lines: readonly string[];
    readonly buttons: readonly {
      readonly messageId: string;
      readonly setId: string;
      readonly labels: readonly string[];
      readonly optionIds: readonly string[];
    }[];
    readonly sequences: readonly number[];
    readonly runs: readonly string[];
    readonly next: number | null;
  }>;
  coordinatorMessages(project?: string): Promise<string>;
  text(ref: string): Promise<string>;
  home(threadId: string): string;
  runs(threadId: string): readonly { readonly id: string; readonly status: string }[];
  mainRuns(): readonly { readonly status: string }[];
  until<T>(what: () => T | undefined | false | Promise<T | undefined | false>): Promise<T>;
  readonly failures: unknown[];
  readonly modelResponses: ModelResponse[];
  readonly chatSaw: readonly unknown[];
  beforeChatAnswers?: () => Promise<void>;
  board(threadId: string): Promise<string | undefined>;
  takeOver(threadId: string): Promise<string | undefined>;
  close(): Promise<void>;
}

const words = ({ messages }: AskedModel) => JSON.stringify(messages);
export const lastSaid = ({ messages }: AskedModel) =>
  JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
export const ranTool = ({ messages }: AskedModel) => messages.at(-1)?.role === "tool";
export const heard = words;
const isCheck = (asked: AskedModel) => words(asked).includes("你来验收一件别人做好的东西");
export const COMMIT =
  "git add -A && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m 改动";

const toolTexts = ({ messages }: AskedModel) =>
  messages.flatMap(({ role, content }) =>
    role === "tool" ? [typeof content === "string" ? content : JSON.stringify(content)] : [],
  );

export const ALWAYS_ASKED = [PROJECT_REQUIREMENT_USER_WORDS, PROJECT_REQUIREMENT_AFTER_REFUSAL];

export function checker(input: {
  readonly look: string;
  readonly judge?: (seen: string, requirement: string) => { outcome: string; reason: string };
}): (asked: AskedModel) => ModelAnswer {
  return (asked) => {
    const listed = heard(asked).split("【怎样算做完】")[1]?.split("【做出来的东西】")[0] ?? "";
    const requirements = [...listed.matchAll(/(\d+)\. (.*?)\\n/gu)].map((match) => match[2] ?? "");
    const [seen, ...reports] = toolTexts(asked);
    if (seen === undefined) return { run: input.look };
    const requirement = requirements[reports.length];
    if (requirement === undefined) return { text: "验完了" };
    const always = ALWAYS_ASKED.some(({ text }) => text === requirement);
    const judged = (always ? undefined : input.judge?.(seen, requirement)) ?? {
      outcome: "met",
      reason: "真的试过",
    };
    return {
      tool: "acceptance_report",
      arguments: {
        requirement: reports.length + 1,
        ...judged,
        evidence: [seen.match(/证据编号 (E[0-9a-f]{6})/u)?.[1] ?? "没有"],
      },
    };
  };
}

export async function projectLineBench(
  options: {
    readonly price?: number;
    readonly reserveMicros?: number;
    readonly pace?: { readonly quietMinutes: number; readonly commandMinutes: number };
    readonly modelSilentMs?: number;
    readonly finalCheckAgainMs?: number;
    readonly github?: GithubApp;
    readonly chat?: readonly ScriptedReply[];
  } = {},
): Promise<ProjectLineBench> {
  const root = await mkdtemp(path.join(tmpdir(), "project-lines-"));
  await mkdir(path.join(root, "data"));
  const file = path.join(root, "data", "product.sqlite");
  await copyMigratedDatabase(file);
  const database = openQualifiedDatabase(file);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token)
       VALUES (?, ?, ?, 0, 'active', 1, 1)`,
    )
    .run(deploymentId, ownerId, agentId);
  database
    .prepare(
      `INSERT INTO authority_leases (id, owner_id, agent_id, deployment_id, holder_id,
         authority_epoch, fencing_token, acquired_at, expires_at)
       VALUES (?, ?, ?, ?, 'holder-projects', 1, 1, ?, ?)`,
    )
    .run(leaseId, ownerId, agentId, deploymentId, now(), "2099-01-01T00:00:00.000Z");
  const query = <Row>(sql: string, ...parameters: unknown[]) =>
    database.prepare(sql).all(...parameters) as Row[];

  const joinedMidAnswer: { readonly runId: string; readonly text: string }[] = [];
  const modelResponses: ModelResponse[] = [];
  const asked: AskedModel[] = [];
  const checks: AskedModel[] = [];
  const judged: OutboundContentCheckRequest[] = [];
  const upstream = createServer((incoming, response) => {
    if (incoming.url?.startsWith("/v1/magpie/quotas")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: bench.quotas }));
      return;
    }
    let sent = "";
    incoming.on("data", (data) => {
      sent += data;
    });
    incoming.on("end", async () => {
      const question: AskedModel = {
        ...(JSON.parse(sent) as AskedModel),
        key: incoming.headers.authorization,
      };
      const checking = isCheck(question);
      const list = checking ? checks : asked;
      list.push(question);
      const count = list.length;
      const reply = await (checking ? bench.check : bench.answer)(question, count);
      if (response.destroyed) return;
      if ("status" in reply) {
        response.writeHead(reply.status, { "content-type": "application/json" });
        response.end(JSON.stringify(reply.body ?? { error: { message: "模型那边出错" } }));
        return;
      }
      if ("heartbeat" in reply) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(reply.heartbeat);
        const beat = setInterval(() => response.write(reply.heartbeat), 100);
        response.once("close", () => clearInterval(beat));
        return;
      }
      const chunk = (choices: unknown[], extra: object = {}) =>
        `data: ${JSON.stringify({ id: `a${count}`, object: "chat.completion.chunk", created: 1, model: "project-model", choices, ...extra })}\n\n`;
      const delta =
        "text" in reply
          ? { role: "assistant", content: reply.text }
          : {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `${checking ? "check" : "call"}-${count}`,
                  type: "function",
                  function:
                    "run" in reply
                      ? { name: "bash", arguments: JSON.stringify({ command: reply.run }) }
                      : { name: reply.tool, arguments: JSON.stringify(reply.arguments) },
                },
              ],
            };
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "x-magpie-provider": "opencode-go",
        ...(bench.answeredBy ? { "x-magpie-model": bench.answeredBy.model } : {}),
      });
      response.write(chunk([{ index: 0, delta, finish_reason: null }]));
      response.write(
        chunk([{ index: 0, delta: {}, finish_reason: "text" in reply ? "stop" : "tool_calls" }]),
      );
      response.write(chunk([], { usage: { prompt_tokens: 1000, completion_tokens: 100 } }));
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));

  const socketPath = path.join(root, "project-models.sock");
  const machines = new Map<string, Promise<{ home: string; proxyUrl: string }>>();
  const doors: ReviewedEgress[] = [];
  const closings: (() => Promise<unknown>)[] = [];
  const traffic = new Map<string, EgressTrafficLog>();
  const { authority } = await openEgressAuthority(path.join(root, "egress"), Date.now());
  let onlineNow: ProductionOnlineWork | undefined;
  const home = (threadId: string) =>
    path.join(root, "homes", threadId.slice(-16).replaceAll(":", "-"));
  const projects = new LocalProjects({
    kept: path.join(root, "kept"),
    home,
    forget: (line) => {
      machines.delete(line);
      traffic.delete(line);
    },
    traffic: async (line) =>
      (await traffic.get(line)?.read()) ?? { sites: [], blocked: [], more: false },
  });
  const fileComputer = await localFileComputer(now());
  const computers = localComputers(async ({ project, line }) => {
    if (bench.noRoom) throw new UserComputerError("COMPUTER_WAITING_FOR_MEMORY");
    const existing = machines.get(line);
    if (existing) return existing;
    const machine = (async () => {
      if (!(await projects.opened({ project, line }))) {
        await prepareLocalComputer(home(line));
        await promisify(execFile)("bash", [
          "-c",
          `mkdir -p "$1/work" && cd "$1/work" && git init -q && ${COMMIT}`,
          "prepare",
          home(line),
        ]);
      }
      const place = { ownerId, project, line };
      const log = await trafficLogClosedAfterTest(
        path.join(root, "traffic", `${home(line).split("/").at(-1)}.jsonl`),
        closings,
      );
      traffic.set(line, log);
      const door = await openReviewedEgress({
        host: "127.0.0.1",
        port: 0,
        token: randomBytes(32).toString("hex"),
        line: place,
        authority,
        allows: (target) => projects.allows(line, target),
        review: agreedOrReviewed(
          async (at, url) => (await onlineNow?.maySubmit(at, url)) === true,
          async ({ url }) =>
            bench.leavesSomething(url)
              ? { action: "deny", reason: "LEAVES_SOMETHING_BEHIND" }
              : { action: "allow" },
        ),
        traffic: log,
        relay: projectRelay({ line: place, socketPath, onRequest: () => () => undefined }),
        lookup: (_host, asked, callback) =>
          asked.all
            ? callback(null, [{ address: "127.0.0.1", family: 4 }])
            : callback(null, "127.0.0.1", 4),
      });
      doors.push(door);
      return { home: home(line), proxyUrl: door.proxyUrl };
    })();
    machines.set(line, machine);
    return machine;
  });

  const adapters = createReferenceAdapterSet();
  const protector = new EnvelopePayloadProtector({
    keys: new InMemoryDevelopmentSecretSource({
      "project-lines-key@v1": new Uint8Array(32).fill(29),
    }),
    activeKey: { keyRef: "project-lines-key", kekVersion: "v1", dekVersion: "v1" },
  });
  const chat = await createScriptedModelFixture([
    ...(options.chat ?? []),
    ...Array.from({ length: CHAT_ANSWERS }, () => ({
      text: "好",
      before: () => bench.beforeChatAnswers?.(),
    })),
  ]);
  const price = options.price ?? 1;
  const flatPrice = (each: number) => ({
    input: each,
    output: each,
    cacheRead: each,
    cacheWrite: each,
  });
  const pricing = flatPrice(price);
  const projectDescriptor = {
    ...chat.descriptor,
    ref: PROJECT_MODEL,
    provider: "magpie",
    model: "project-model",
    pricing,
    estimatedCostMicros: options.reserveMicros ?? 1,
  };
  let chatMayAnswer = Promise.resolve();
  let letChatAnswer: () => void = () => undefined;
  const chatBinding = await chat.models.resolve(chat.descriptor.ref);
  const models = {
    resolve: async (ref: string): Promise<PiModelBinding> =>
      ref === PROJECT_MODEL
        ? {
            ...chatBinding,
            model: {
              ...chatBinding.model,
              id: "project-model",
              provider: "magpie",
              api: "openai-completions",
              baseUrl: `http://127.0.0.1:${listeningPort(upstream)}/v1`,
            },
            descriptor: projectDescriptor,
            admissionCost: { pricing, estimatedCostMicros: projectDescriptor.estimatedCostMicros },
            pricingOfAnswer: (model) =>
              bench.answeredBy?.model === model ? flatPrice(bench.answeredBy.price) : null,
            resolveSecret: async () => REAL_KEY,
          }
        : chatMayAnswer.then(() => chat.models.resolve(ref)),
  };
  const failures: unknown[] = [];

  async function service(instanceId: string) {
    const repository = await SqliteProductStateRepository.open({
      stateRoot: root,
      databasePath: file,
      minimumFreeBytes: 0,
      now,
    });
    const payloads = repository.payloadStore(ownerId, agentId);
    const threads = repository.threadRepository();
    const clock = { now };
    let wakeInbox = () => {};
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => fence,
      ownerInbox: { queued: () => wakeInbox() },
    });
    const common = { ...scope, threads, commands, payloads, protector, clock };
    const mainThread = new ProductionMainThread(common);
    const runSources = repository.runExecutionSource(ownerId, agentId);
    const externalContent = new ContextExternalContent({
      configuration: scope,
      state: repository,
      source: runSources,
      authority: () => lease,
      clock,
    });
    const store = repository.subthreads();
    const tasks: ProductionThreadTasks = new ProductionThreadTasks({
      ...common,
      store,
      conversation: (runId) => subthreads.conversation(runId),
    });
    const shelf = new ProductionProjectFiles({
      ...scope,
      store: repository.projects(),
      artifacts: repository.threadArtifacts(),
      files: new ProjectLineFiles({ ownerId, computers, now, root: "files" }),
      payloads,
      protector,
      now,
      onFailure: (code, error) => failures.push({ code, error: String(error) }),
    });
    const subthreads: ProductionSubthreads = new ProductionSubthreads({
      ...common,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread,
      store,
      tasks,
      externalContent,
      threadOf: async (runId) => (await runSources.read(createRunId(runId)))?.threadId,
      projects: repository.projects(),
      attached: (threadId, runId) => shelf.attached(threadId, runId),
    });
    const steering = new ProductionOwnerSteering({
      ...scope,
      payloads,
      protector,
      threads: repository.threadRepository(),
      skills: { readNamedSkill: async () => undefined },
    });
    const systemRef = `system:${instanceId}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref: systemRef,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode("你是 Himawari。"),
        createdAt: now(),
      }),
    );
    const acceptance = new ProductionAcceptance({
      ...scope,
      store: repository.acceptance(),
      payloads,
      protector,
      clock,
    });
    const projectFiles = new ProjectRepository({ ownerId, computers, now });
    const github = options.github
      ? new ProjectGithub({
          ...scope,
          store: repository.projectGithub(),
          app: options.github,
          publicOrigin: "https://himawari.test",
          payloads,
          protector,
          clock,
          checksAppearWithinMs: 1_000,
          onFailure: (code, error) => failures.push({ code, error: String(error) }),
        })
      : undefined;
    const allowance = new ModelAllowance({
      quotas: async () =>
        (await fetch(`http://127.0.0.1:${listeningPort(upstream)}/v1/magpie/quotas?kept=1`)).json(),
      elsewhere: async () => [],
      now,
      onFailure: (error) => failures.push({ allowance: String(error) }),
    });
    const presence = new PushPresence();
    const messageOptions = new ProductionMessageOptions({
      ...common,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      state: repository,
      authority: () => lease,
      registry: productionToolActionRegistry(),
      mainThread: { read: () => mainThread.ensure() },
    });
    const work = new ProductionProjectWork({
      modelBackAt: () => allowance.backAt(),
      ownerWatching: () => phone === undefined || presence.ownerLooking(now()),
      choices: {
        under: (input) => messageOptions.offerUnder(input),
        ofRun: (runId) => messageOptions.labelsOfRun(runId),
      },
      ...(github ? { github } : {}),
      ...scope,
      store: repository.projects(),
      desk: subthreads.projectDesk,
      files: shelf,
      acceptance,
      repository: projectFiles,
      ledger: repository.actionLedger(),
      messenger: { commands, push: repository.pushOutbox() },
      payloads,
      protector,
      clock,
      ...(options.finalCheckAgainMs ? { finalCheckAgainMs: options.finalCheckAgainMs } : {}),
      onFailure: (code, error) => failures.push({ code, error: String(error) }),
    });
    subthreads.attachProjects(work);
    presence.whenOwnerComes(() => void work.ownerCame());
    const browserFiles = new ProductionBrowserFiles({
      ownerId,
      computer: createProductionComputerTools({
        computers: fileComputer.computers,
        runtimeRoot: () => "/runtime",
      }),
      fileChanges: new ProductionFileChanges({
        scope,
        store: repository.threadArtifacts(),
        ledger: repository.actionLedger(),
        ids: { next: (prefix: string) => `${prefix}:${randomUUID()}` },
        now,
      }),
      grant: async () => GRANT,
      inlineTokens: async () => 1_000,
      now: () => Date.now(),
    });
    const onlineWork = new ProductionOnlineWork({
      ...scope,
      store: repository.projects(),
      desk: subthreads.projectDesk,
      computers: projects,
      files: new ProjectLineFiles({ ownerId, computers, now }),
      workspace: onlineWorkspace({ files: browserFiles, scope, payloads, protector, now }),
      artifacts: repository.threadArtifacts(),
      payloads,
      protector,
      clock,
      onFailure: (code, error) => failures.push({ code, error: String(error) }),
    });
    onlineNow = onlineWork;
    subthreads.attachProjects(onlineWork);
    const toolActions = productionToolActionRegistry();
    const authorizationStore = repository.authorizationStore();
    const tools = new ProductionRuntimeTools({
      ...runtimeToolFixture().options,
      ...scope,
      clock,
      toolActions,
      subthreads,
      online: onlineWork,
      projects: work,
      workspaceFiles: browserFiles,
      outboundContent: outboundContentGate({
        answer: (request) => {
          judged.push(request);
          return { verdict: bench.carries(request) ? "carries" : "clean", confidence: 1000 };
        },
      }),
      ownerScope: new OwnerScopeAuthorization({
        externalContent,
        allowances: new OwnerAllowances({
          configuration: scope,
          state: repository,
          store: authorizationStore,
          authority: () => lease,
          clock,
        }),
        configuration: scope,
        store: authorizationStore,
        audit: repository.auditLedger(),
        state: repository,
        authority: () => lease,
        source: runSources,
        registry: toolActions,
        clock,
        ids: { next: (kind: string) => `${kind}:${randomUUID()}` },
        intentLifetimeMs: 600_000,
      }),
    });
    const lines = new ProductionProjects({
      files: shelf,
      ...scope,
      online: onlineWork,
      acceptance,
      onReportRefused: (threadId, code) => failures.push({ threadId, code }),
      onLetter: (input) => work.letter(input),
      onSteps: (input) => work.steps(input),
      sessionOf: (line) => work.sessionOf(line),
      store: repository.projects(),
      computers,
      models,
      egress: testModelEgress(),
      remainingMicros: (threadId) => subthreads.remainingMicros(threadId),
      modelBackAt: () => allowance.backAt(),
      onRunEnded: () => subthreads.projectRunEnded(),
      usage: {
        store: repository.modelUsage(),
        onFailure: (error) =>
          failures.push(
            `${now()} ${JSON.stringify(error)} ${String((error as Error)?.stack ?? error)}`,
          ),
      },
      onModelResponse: (_request, response) => {
        allowance.answered(response);
        modelResponses.push(response);
      },
      now,
      runArrivesWithinMs: 5_000,
    });
    const runs = createProductionRunComposition({
      projects: lines,
      ...(options.pace ? { projectPace: options.pace } : {}),
      runObservations: {
        store: repository.runObservations(),
        onFailure: (error) => failures.push({ observation: String(error) }),
      },
      onProjectPiFailure: (_request, code, detail) => failures.push({ code, detail }),
      timeZone: fixedTimeZone("Asia/Tokyo"),
      egress: testModelEgress(),
      configuration: {
        ...scope,
        concurrency: { totalRuns: 1, foregroundReserved: 0, perCategory: {} },
        deadlines: { runMs: 60_000, workerRequestMs: 10_000, providerRequestMs: 10_000 },
      },
      repository,
      authority: {
        authorityFence: () => fence,
        authorityLease: () => lease,
        assertActive: async () => undefined,
        isAccepting: () => true,
      },
      models,
      modelRegistry: [chat.descriptor, projectDescriptor],
      protector,
      memory: adapters.memory,
      tools: options.chat
        ? {
            listAuthorized: (runId) => tools.listAuthorized(runId),
            preflight: (invocation) => tools.preflight(invocation),
            execute: (invocation, given) => tools.execute(invocation, given),
            subscribeSteer: (runId, listener) => steering.subscribe(runId, listener),
          }
        : {
            listAuthorized: async () => [],
            preflight: async () => ({
              allowed: true,
              permissionDecisionRef: "test-policy",
              reasonCode: "test",
            }),
            execute: async () => ({ content: [] }) as never,
            subscribeSteer: (runId, listener) => steering.subscribe(runId, listener),
          },
      policy: async (source) => ({
        modelRef: (await subthreads.isProjectLine(source.threadId ?? ""))
          ? PROJECT_MODEL
          : chat.descriptor.ref,
        systemInstructionRef: systemRef,
        policyVersion: "project-lines-policy",
        policies: [],
        capabilities: [],
        memoryLimit: 5,
      }),
      clock,
      ids: { next: (kind) => `${kind}:${randomUUID()}` },
      instanceId,
      cwd: root,
      agentDir: path.join(root, "pi-agent"),
      onFailure: ({ phase, error }) =>
        failures.push({ phase, error: String(error), stack: (error as Error)?.stack }),
    });
    const inbox = new ProductionInbox({
      scope,
      store: repository.inbox(),
      payloads,
      protector,
      clock,
    });
    subthreads.registerSources(inbox.sources);
    registerOwnerMessageSource(inbox.sources);
    subthreads.attach({
      inbox,
      cancelThreadRuns: cancelSubthreadRuns({
        listRuns: (id) => threads.listRuns(ownerId, agentId, id as never),
        cancelRun: ({ runId, command }) =>
          runs.coordinator.cancel({
            ...scope,
            runId,
            authority: lease,
            command,
            reasonCode: "OWNER_REQUESTED_STOP",
          }),
        onFailure: (runId, error) => failures.push({ runId, error: String(error) }),
      }),
    });
    const worker = new ProductionInboxWorker({
      scope,
      inbox,
      store: repository.inbox(),
      payloads,
      protector,
      clock,
      delivery: new ProductionInboxDelivery({
        changes: repository.storedChanges(),
        ...common,
        mainThread,
        runs: repository.runLifecycle(ownerId, agentId, fence),
        ledger: repository.decisionLedger(),
        externalContent,
        registry: new InboxRunRegistry(),
        searchTexts: new Map(),
        wakeRuns: () => undefined,
        lookAnywayMs: 20,
        subthreads,
        ownerMessages: new ProductionOwnerMessages({
          ...scope,
          threads,
          steering,
          passOn: (said) => work.ownerSpoke(said),
          limit: () => 20,
          clock,
          pollMs: 20,
          released: () => runs.loop.wakeup(),
        }),
        steerRun: (runId, ref, text) => {
          const joined = steering.steer(runId, { ref, modelContent: text });
          if (joined) joinedMidAnswer.push({ runId, text });
          return joined;
        },
        checkpoints: repository.runCheckpointStore(ownerId, agentId, fence),
      }),
    });
    const loop = new InboxLoop({
      worker,
      intervalMs: 10 * 60_000,
      onFailure: (error) =>
        failures.push(
          `${now()} ${JSON.stringify(error)} ${String((error as Error)?.stack ?? error)}`,
        ),
    });
    wakeInbox = () => loop.wake();
    inbox.onQueued(() => loop.wake());
    github?.onHeard(() => loop.wake());
    const gateway = buildHttpGatewayServer({
      publicOrigin: "https://himawari.test",
      ...(github ? { githubEvents: github.receive.bind(github) } : {}),
    });
    const relay = await serveProjectModelRelay(
      {
        ...lines.relay(runs.admission),
        maximumRequestBytes: 8 * 1024 * 1024,
        ...(options.modelSilentMs ? { silentMs: options.modelSilentMs } : {}),
        onFailure: (error) =>
          failures.push(
            `${now()} ${JSON.stringify(error)} ${String((error as Error)?.stack ?? error)}`,
          ),
      },
      socketPath,
    );
    void runs.loop.start();
    loop.start();
    return {
      repository,
      payloads,
      threads,
      commands,
      mainThread,
      subthreads,
      work,
      presence,
      messageOptions,
      tools,
      github,
      hear: async (
        repository: string,
        signedWith: string = options.github?.hookSecret(repository) ?? "",
      ) => {
        const body = JSON.stringify({ repository: { full_name: repository } });
        const answered = await gateway.inject({
          method: "POST",
          url: "/api/github/events",
          headers: {
            host: "himawari.test",
            "content-type": "application/json",
            "x-github-event": "check_suite",
            "x-hub-signature-256": `sha256=${createHmac("sha256", signedWith).update(body).digest("hex")}`,
          },
          payload: body,
        });
        return answered.statusCode;
      },
      gateway: createProductionApprovalGateway({
        configuration: scope,
        repository,
        access: { authorize: async () => ({ allowed: true, reasonCode: "TEST_OWNER" }) },
        recentAuthentication: {
          assertRecentAuthentication: async () => {
            throw new Error("unused");
          },
        },
        clock,
        executionAuthority: () => lease,
        authority: () => fence,
        projectsControl: new ProductionProjectsControl({
          configuration: scope,
          work,
          ...(github ? { github } : {}),
          files: shelf,
          repository: projectFiles,
          lines,
          clock,
        }),
      }),
      acceptance,
      budgetOf: (threadId: string) =>
        repository.projects().readBudget({ ...scope, threadId } as never),
      stop: async (kind: "handover" | "plain") => {
        await loop.stop();
        runs.dispatcher.stopAccepting();
        const drained = runs.loop.stop(20_000);
        if (kind === "handover") await runs.coordinator.pauseAllForHandover(10_000);
        await runs.coordinator.interruptAllExecutions("SERVICE_STOPPING");
        await drained;
        await relay.close();
        await runs.titles?.stop();
        await repository.close();
      },
    };
  }

  let instances = 1;
  let phone: boolean | undefined;
  let live = await service("service-1");
  let calls = 0;
  const approvals: ProjectApproval[] = [];

  const ownerRun = async (said = "用户的私房话", threadId?: string) => {
    calls += 1;
    const ref = `owner:${calls}`;
    const main = (threadId ?? (await live.mainThread.ensure())) as Awaited<
      ReturnType<typeof live.mainThread.ensure>
    >;
    await live.payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(said),
        createdAt: now(),
      }),
    );
    await live.commands.admitOwnerMessage({
      ...scope,
      threadId: main,
      expectedThreadRevision: (await live.threads.read(ownerId, agentId, main))?.revision ?? 0,
      sessionId: createSessionId(`session-${calls}`),
      idempotencyKey: ref,
      contentRef: ref as never,
      sourceProofRef: "owner-proof",
      dataClassification: "private",
      resultRef: ref as never,
    });
    return query<{ run_id: string }>(
      "SELECT run_id FROM thread_messages WHERE content_ref = ?",
      ref,
    )[0]?.run_id as string;
  };
  const call = async (tool: string, args: Record<string, unknown>) =>
    (await live.subthreads.run({
      runId: createRunId(await ownerRun()),
      toolCallId: `call-${calls}`,
      capabilityRef: `owner.subthread.${tool}`,
      arguments: args,
      dataClassification: "private",
    } as never)) as { value: Record<string, unknown> };
  const useProjects = async (runId: string, args: Record<string, unknown>) => {
    calls += 1;
    return live.work.run(
      {
        runId: createRunId(runId),
        toolCallId: `call-${calls}`,
        capabilityRef: PROJECT_CAPABILITY_REF,
        arguments: args,
        dataClassification: "private",
      } as never,
      {
        authorize: async (approval) => {
          if (approval) approvals.push(approval);
        },
      },
    );
  };
  const inMain = async (said: string, args: Record<string, unknown>) =>
    useProjects(await ownerRun(said), args);
  const coordinatorOf = (project: string) =>
    query<{ thread_id: string }>(
      `SELECT c.thread_id FROM project_coordinators c JOIN projects p ON p.id = c.project_id
       WHERE p.name = ?`,
      project,
    )[0]?.thread_id;
  const asCoordinator = async (project: string, args: Record<string, unknown>) => {
    const run = await bench.until(
      () =>
        query<{ id: string }>(
          "SELECT id FROM runs WHERE thread_id = ? ORDER BY created_at DESC, id LIMIT 1",
          coordinatorOf(project),
        )[0],
    );
    return (await useProjects(run.id, args)).value as Record<string, unknown>;
  };
  const manage = async ({ said, ...args }: Record<string, unknown>) => {
    const { action, project, ...rest } = args;
    if (action === "view" || typeof project !== "string")
      return (await inMain("做到哪了", args)).value as Record<string, unknown>;
    const agreeing =
      (typeof said === "string" ? said : undefined) ??
      [
        "同意",
        ...(rest["repository"] === undefined ? [] : [`代码放 ${rest["repository"]}`]),
        ...(rest["budget"] === undefined ? [] : [`最多花 ${rest["budget"]} 美元`]),
      ].join("，");
    const says = ["start", "merge", "auto_merge", "budget", "drop", "revise"].includes(
      action as string,
    );
    if (says || coordinatorOf(project) === undefined)
      await inMain(agreeing, { action: action === "start" ? "start" : "tell", project });
    return asCoordinator(project, {
      action: action === "start" ? "plan" : action,
      ...rest,
      ...(says ? { said: agreeing } : {}),
    });
  };
  const heldRun = async () => {
    letChatAnswer();
    chatMayAnswer = new Promise((resolve) => {
      letChatAnswer = resolve;
    });
    return ownerRun();
  };
  const onlineCall = async (
    args: Record<string, unknown> = {},
    runId?: string,
  ): Promise<RuntimeToolInvocation> => {
    const asking = createRunId(runId ?? (await heldRun()));
    calls += 1;
    return {
      runId: asking,
      toolCallId: `call-${calls}`,
      capabilityRef: ONLINE_CAPABILITY_REF,
      arguments: (args["action"] === "change"
        ? args
        : {
            action: "start",
            title: "查房租",
            matter: "rents",
            objective: "把两个城市的房租画成图",
            background: "租房参考",
            done_when: "有一张图",
            avoid: "不要注册账号",
            deliver: "一张图",
            ...args,
          }) as RuntimeToolInvocation["arguments"],
      dataClassification: "private",
      executionDeadlineAt: new Date(Date.now() + 60_000).toISOString(),
      context: {
        threadId: await live.mainThread.ensure(),
        modelRef: "model",
        executionLease: lease,
      } as never,
    };
  };
  const use: ProjectLineBench["use"] = async (invocation, options = { tellFirst: false }) => {
    await live.tools.listAuthorized(invocation.runId);
    const result = await live.tools.execute(invocation, options);
    if (result.outcome === "succeeded") letChatAnswer();
    return result;
  };
  const online = async (args: Record<string, unknown> = {}) => {
    const result = await use(await onlineCall(args));
    if (result.outcome !== "succeeded") throw new Error(JSON.stringify(result));
    return (JSON.parse(result.modelContent) as { subthread: string }).subthread;
  };
  const text = async (ref: string) => {
    const payload = await live.payloads.get(ref as never);
    return payload
      ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
      : "";
  };

  const messagesIn = async (threadId: string) => {
    const rows = query<{ content_ref: string }>(
      "SELECT content_ref FROM thread_messages WHERE thread_id = ? ORDER BY sequence",
      threadId,
    );
    const joined = joinedMidAnswer.filter(
      ({ runId }) => query("SELECT 1 FROM runs WHERE id = ? AND thread_id = ?", runId, threadId)[0],
    );
    return [
      ...(await Promise.all(rows.map((row) => text(row.content_ref)))),
      ...joined.map((each) => each.text),
    ].join("\n");
  };

  const bench: ProjectLineBench = {
    asked,
    checks,
    failures,
    modelResponses,
    chatSaw: chat.observed,
    board: (threadId) => live.work.board(threadId),
    takeOver: (threadId) => live.work.takeOver(threadId),
    answer: () => ({ text: "做好了" }),
    check: checker({ look: "ls" }),
    noRoom: false,
    answeredBy: null,
    quotas: [],
    wake: () => live.subthreads.projectRunEnded(),
    approvals,
    manage,
    inMain,
    inRun: useProjects,
    asCoordinator,
    coordinatorOf,
    onlineCall,
    use,
    online,
    heldRun,
    carries: () => false,
    leavesSomething: () => true,
    judged,
    cards: async () =>
      (
        (await live.repository
          .authorizationStore()
          .listApprovals(ownerId, agentId)) as readonly GovernedApprovalRequest[]
      ).filter(({ status }) => status === "pending"),
    answerCard: (card, decision) =>
      answerApproval(
        live.repository.authorizationStore(),
        card,
        decision,
        (kind) => `${kind}:${randomUUID()}`,
      ),
    attach: async (runId, name, bytes) => {
      const copyRef = `upload:${randomUUID()}`;
      await live.payloads.put(
        await protector.protect({
          ...scope,
          ref: copyRef,
          contentType: "application/octet-stream",
          dataClassification: "private",
          plaintext: bytes,
          createdAt: now(),
        }),
      );
      await live.repository.threadArtifacts().register({
        ...scope,
        artifact: {
          id: `artifact:${randomUUID()}`,
          threadId: await live.mainThread.ensure(),
          runId,
          toolCallId: copyRef,
          source: "upload",
          path: name,
          kind: "document",
          mediaType: "text/plain",
          sizeBytes: bytes.byteLength,
          sha256: null,
          copyRef,
          overlapped: false,
          createdAt: now(),
        },
      });
    },
    projects,
    record: (threadId) => live.subthreads.onlineComputer(threadId),
    maySubmit: async (computer, url) => {
      const [line] = query<{ project_id: string }>(
        "SELECT project_id FROM project_lines WHERE thread_id = ?",
        computer,
      );
      return (
        (await onlineNow?.maySubmit(
          { ownerId, project: line?.project_id ?? "none", line: computer },
          url,
        )) === true
      );
    },
    workspace: fileComputer.workspace,
    putInWorkspace: async (file, content) => {
      for (const folder of [fileComputer.workspace, fileComputer.draft]) {
        await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
        await writeFile(path.join(folder, file), content);
      }
    },
    artifacts: async () =>
      (
        await live.repository.threadArtifacts().list({
          ...scope,
          threadId: null,
          kind: null,
          latestOnly: true,
          search: null,
          before: null,
          limit: 100,
        })
      ).items,
    handedBack: async (runIds) =>
      (await live.repository.threadArtifacts().handedBack({ ...scope, runIds })).map(
        ({ toRunId, artifact }) => `${toRunId} ${artifact.path}`,
      ),
    acceptance: () => live.acceptance,
    budgetOf: (threadId) => live.budgetOf(threadId),
    ask: async (type, payload, ownerId = scope.ownerId) =>
      gatewayV2MessageSchema.parse(
        await live.gateway.request(
          signedIn(ownerId),
          message(
            { kind: "query", type, payload, authorizationRef: null },
            ownerId,
          ) as GatewayV2Query,
        ),
      ).payload as unknown as Readonly<Record<string, unknown>>,
    tell: async (type, payload) => {
      await live.gateway.request(
        signedIn(scope.ownerId),
        message(
          { kind: "command", type, payload, authorizationRef: null, idempotencyKey: randomUUID() },
          scope.ownerId,
        ) as GatewayV2Command,
      );
    },
    open: async ({ also, ...input }) => {
      const order = {
        title: "做记账网页",
        goal: "做一个记账网页",
        done_when: ["能记一笔并看到合计"],
        ...input,
      };
      const { title, goal, done_when } = order;
      const started = await manage({
        action: "start",
        project: "记账网页",
        background: "给家里用",
        avoid: "不要上线",
        ...order,
        ...(Array.isArray(also)
          ? {
              lines: [
                { title, text: goal, done_when, covers: done_when.map((_, index) => index + 1) },
                ...also,
              ],
            }
          : {}),
      });
      const [first] = (started["lines"] ?? [started]) as { subthread: string }[];
      return first?.subthread as string;
    },
    send: (said, doneWhen) =>
      manage({
        action: "change",
        project: "记账网页",
        text: said,
        ...(doneWhen === undefined ? {} : { title: "改一处", done_when: doneWhen }),
      }),
    talkToMain: (said) => ownerRun(said),
    talkIn: (threadId, said) => ownerRun(said, threadId),
    hear: (repository, signedWith) => live.hear(repository, signedWith),
    githubAccess: (line) =>
      githubAccessOf(live.github as ProjectGithub)(line, new AbortController().signal),
    stop: async (threadId) => {
      const project = query<{ name: string }>(
        `SELECT p.name FROM project_lines l JOIN projects p ON p.id = l.project_id
         JOIN project_coordinators c ON c.project_id = p.id WHERE l.thread_id = ?`,
        threadId,
      )[0]?.name;
      return project === undefined
        ? call("subthread_stop", { subthread: threadId, reason: "不要了" })
        : asCoordinator(project, { action: "stop", line: threadId });
    },
    restart: async (kind) => {
      await live.stop(kind);
      instances += 1;
      live = await service(`service-${instances}`);
    },
    query,
    text,
    messageProjects: () => {
      const messages = query<object>(
        "SELECT id, role, message_status AS status, run_id AS runId FROM thread_messages ORDER BY sequence",
      );
      return messageProjectsReader(live.repository.projects()).projects({
        ...scope,
        messages: messages as never,
      });
    },
    shownIn: async (threadId, afterSequence = 0, limit = 200) => {
      const adapter = new ProductThreadGatewayAdapter({
        repository: live.threads,
        queries: new ThreadQueryService(live.threads),
        clock: { now },
        messageOptions: live.messageOptions,
        movedWords: movedWordsReader({
          store: live.repository.projects(),
          threads: live.threads,
          mainThread: () => live.mainThread.ensure(),
        }),
      } as never);
      const shown = (await adapter.query({
        authentication: signedIn(scope.ownerId),
        query: threadGatewayMessageSchema.parse({
          schemaVersion: "gateway.thread.v3",
          kind: "query",
          type: "thread.detail",
          messageId: randomUUID(),
          correlationId: randomUUID(),
          causationId: null,
          scope,
          authority: { deploymentId, authorityEpoch: 1, fencingToken: 1 },
          actor: { actorType: "client", actorId: "device-projects" },
          payload: { threadId, afterSequence, limit },
        }) as never,
      })) as Extract<ThreadGatewayMessage, { type: "thread.detail_snapshot" }>;
      return {
        lines: await Promise.all(
          shown.payload.messages.map(
            async (one) =>
              `${one.saidInMainChat ? "主对话 " : ""}${one.role === "owner" ? "你" : "她"}：${await text(one.contentRef)}${one.moved ? `（${one.moved.direction === "to_main" ? "转给主对话" : `在${one.moved.project}里说的`}）` : ""}`,
          ),
        ),
        buttons: shown.payload.messages.flatMap(({ messageId, options: shownOptions }) =>
          shownOptions
            ? [
                {
                  messageId,
                  setId: shownOptions.setId,
                  labels: shownOptions.items.map(({ label }) => label),
                  optionIds: shownOptions.items.map(({ optionId }) => optionId),
                },
              ]
            : [],
        ),
        sequences: shown.payload.messages.map(({ sequence }) => sequence),
        runs: shown.payload.runs.map(({ runId }) => runId),
        next: shown.payload.nextSequence,
      };
    },
    ownerLooks: (looking) => {
      phone = looking;
      live.presence.beat("device:phone", looking, now());
    },
    tap: async (threadId, label) => {
      const { buttons } = await bench.shownIn(threadId);
      const found = buttons.findLast(({ labels }) => labels.includes(label));
      const at = found?.labels.indexOf(label) ?? -1;
      if (!found || at < 0) throw new Error(`没有“${label}”这个按钮：${JSON.stringify(buttons)}`);
      await live.messageOptions.choose({
        ...scope,
        threadId,
        messageId: found.messageId,
        setId: found.setId,
        optionId: found.optionIds[at],
        idempotencyKey: randomUUID(),
        authentication: signedIn(scope.ownerId),
      } as never);
    },
    mainMessages: async () => messagesIn(await live.mainThread.ensure()),
    coordinatorMessages: async (project = "记账网页") => messagesIn(coordinatorOf(project) ?? ""),
    home,
    git: async (threadId, ...args) =>
      (
        await promisify(execFile)("git", ["-C", path.join(home(threadId), "work"), ...args])
      ).stdout.trim(),
    runs: (threadId) =>
      query<{ id: string; status: string }>(
        "SELECT id, status FROM runs WHERE thread_id = ? ORDER BY created_at, id",
        threadId,
      ),
    mainRuns: () =>
      query<{ status: string }>(
        "SELECT status FROM runs WHERE thread_id NOT IN (SELECT thread_id FROM project_lines UNION SELECT thread_id FROM project_coordinators)",
      ),
    until: async (what) => {
      const limit = Date.now() + (Number(process.env["BENCH_LIMIT"]) || 75_000);
      for (;;) {
        const value = await what();
        if (value) return value;
        if (Date.now() > limit)
          throw new Error(
            `一直没等到 ${JSON.stringify([failures, query("SELECT id, status, thread_id FROM runs")])}`,
          );
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close: async () => {
      letChatAnswer();
      await live.stop("plain");
      for (const line of machines.keys())
        await computers
          .exec({
            ownerId,
            project: { project: "", line },
            argv: [
              "bash",
              "-c",
              'for pid in "$HIMAWARI_PI_LIVE"/*/pi.pid; do kill -KILL -- "-$(cat "$pid")" 2>/dev/null; done; true',
            ],
            allowedDomains: [],
            deadlineAt: now(),
            maxOutputBytes: 1024,
          })
          .catch(() => undefined);
      for (const door of doors) await door.close();
      for (const close of closings) await close();
      upstream.closeAllConnections();
      await new Promise((resolve) => upstream.close(resolve));
      await fileComputer.close();
      database.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return bench;
}
