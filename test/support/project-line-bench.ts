import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fixedTimeZone, ThreadCommandService } from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunId,
  createSessionId,
} from "@himawari-agent/domain";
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
import type { ModelResponse, PiModelBinding } from "@himawari-agent/runtime-pi";
import type { GithubAccess, ProjectLine } from "@himawari-agent/runtime-sandbox/computers";
import {
  createReferenceAdapterSet,
  ScriptedWorkerRunPort,
  testModelEgress,
} from "@himawari-agent/testing";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { ProductionAcceptance } from "../../apps/agent-service/src/production-acceptance.ts";
import { ProductionInbox } from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import {
  InboxLoop,
  ProductionInboxWorker,
} from "../../apps/agent-service/src/production-inbox-worker.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { ProductionOwnerSteering } from "../../apps/agent-service/src/production-owner-steering.ts";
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
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import {
  cancelSubthreadRuns,
  ProductionSubthreads,
} from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { createFauxModelFixture } from "../../packages/runtime-pi/test/faux-model-fixture.ts";
import {
  listeningPort,
  localComputers,
  prepareLocalComputer,
  toProjectRelay,
  tunnelToItself,
} from "./local-project-computers.ts";

const ownerId = createOwnerId("owner-projects");
const agentId = createAgentId("agent-projects");
const deploymentId = createDeploymentId("deployment-projects");
const leaseId = createAuthorityLeaseId("lease-projects");
const scope = { ownerId, agentId };
const fence = { deploymentId, authorityEpoch: 1, fencingToken: 1 };
const lease = { leaseId, fencingToken: 1 };
const now = () => new Date().toISOString();
const CHAT_ANSWERS = 40;
const PROJECT_MODEL = "magpie:project-model";
export const REAL_KEY = "the-real-model-key";

export interface AskedModel {
  readonly key: string | undefined;
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
}

export type ModelAnswer =
  | { readonly text: string }
  | { readonly run: string }
  | { readonly tool: string; readonly arguments: Readonly<Record<string, unknown>> }
  | { status: number; body?: object };

export interface ProjectLineBench {
  readonly asked: AskedModel[];
  readonly checks: AskedModel[];
  answer: (asked: AskedModel, count: number) => ModelAnswer | Promise<ModelAnswer>;
  check: (asked: AskedModel, count: number) => ModelAnswer | Promise<ModelAnswer>;
  answeredBy: { readonly model: string; readonly price: number } | null;
  open(input: Record<string, unknown>): Promise<string>;
  manage(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  send(text: string, doneWhen?: readonly string[]): Promise<unknown>;
  readonly approvals: readonly ProjectApproval[];
  acceptance(): ProductionAcceptance;
  talkToMain(): Promise<string>;
  hear(repository: string, signedWith?: string): Promise<number>;
  githubAccess(line: ProjectLine): Promise<GithubAccess | null>;
  stop(threadId: string): Promise<unknown>;
  git(threadId: string, ...args: string[]): Promise<string>;
  restart(kind: "handover" | "plain"): Promise<void>;
  query<Row>(sql: string, ...parameters: unknown[]): Row[];
  mainMessages(): Promise<string>;
  text(ref: string): Promise<string>;
  home(threadId: string): string;
  runs(threadId: string): readonly { readonly id: string; readonly status: string }[];
  mainRuns(): readonly { readonly status: string }[];
  until<T>(what: () => T | undefined | false | Promise<T | undefined | false>): Promise<T>;
  readonly failures: unknown[];
  readonly modelResponses: ModelResponse[];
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
    const judged = input.judge?.(seen, requirement) ?? { outcome: "met", reason: "真的试过" };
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
  options: { readonly price?: number; readonly quietMs?: number; readonly github?: GithubApp } = {},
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
  database.close();
  const query = <Row>(sql: string, ...parameters: unknown[]) => {
    const handle = openQualifiedDatabase(file);
    try {
      return handle.prepare(sql).all(...parameters) as Row[];
    } finally {
      handle.close();
    }
  };

  const modelResponses: ModelResponse[] = [];
  const asked: AskedModel[] = [];
  const checks: AskedModel[] = [];
  const upstream = createServer((incoming, response) => {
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
  const machines = new Map<string, Promise<{ home: string; proxyPort: number }>>();
  const proxies: Server[] = [];
  const home = (threadId: string) => path.join(root, "homes", threadId.slice(-16));
  const computers = localComputers(({ project, line }) => {
    const existing = machines.get(line);
    if (existing) return existing;
    const machine = (async () => {
      await prepareLocalComputer(home(line));
      await promisify(execFile)("bash", [
        "-c",
        `mkdir -p "$1/work" && cd "$1/work" && git init -q && ${COMMIT}`,
        "prepare",
        home(line),
      ]);
      const proxy = createServer(toProjectRelay(socketPath, { ownerId, project, line }));
      tunnelToItself(proxy);
      proxies.push(proxy);
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      return { home: home(line), proxyPort: listeningPort(proxy) };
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
  const chat = await createFauxModelFixture(
    "好",
    undefined,
    [],
    Array.from({ length: CHAT_ANSWERS }, () => "好"),
  );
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
    estimatedCostMicros: 1,
  };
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
            admissionCost: { pricing, estimatedCostMicros: 1 },
            pricingOfAnswer: (model) =>
              bench.answeredBy?.model === model ? flatPrice(bench.answeredBy.price) : null,
            resolveSecret: async () => REAL_KEY,
          }
        : chat.models.resolve(ref),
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
    const commands = new ThreadCommandService({
      repository: threads,
      clock,
      authority: () => fence,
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
    const subthreads: ProductionSubthreads = new ProductionSubthreads({
      ...common,
      timeZone: fixedTimeZone("Asia/Tokyo"),
      mainThread,
      store,
      tasks,
      externalContent,
      threadOf: async (runId) => (await runSources.read(createRunId(runId)))?.threadId,
      projects: repository.projects(),
    });
    const steering = new ProductionOwnerSteering({ ...scope, payloads, protector });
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
    const work = new ProductionProjectWork({
      ...(github ? { github } : {}),
      ...scope,
      store: repository.projects(),
      desk: subthreads.projectDesk,
      acceptance,
      repository: new ProjectRepository({ ownerId, computers, now }),
      ledger: repository.actionLedger(),
      payloads,
      protector,
      clock,
      onFailure: (code, error) => failures.push({ code, error: String(error) }),
    });
    subthreads.attachProjects(work);
    const projects = new ProductionProjects({
      ...scope,
      acceptance,
      onReportRefused: (threadId, code) => failures.push({ threadId, code }),
      store: repository.projects(),
      computers,
      models,
      egress: testModelEgress(),
      remainingMicros: (threadId) => subthreads.remainingMicros(threadId),
      onRunEnded: () => subthreads.projectRunEnded(),
      usage: {
        store: repository.modelUsage(),
        onFailure: (error) =>
          failures.push(
            `${now()} ${JSON.stringify(error)} ${String((error as Error)?.stack ?? error)}`,
          ),
      },
      onModelResponse: (_request, response) => modelResponses.push(response),
      now,
      runArrivesWithinMs: 5_000,
    });
    const runs = createProductionRunComposition({
      projects,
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
      tools: {
        listAuthorized: async () => [],
        preflight: async () => ({
          allowed: true,
          permissionDecisionRef: "test-policy",
          reasonCode: "test",
        }),
        execute: async () => ({ content: [] }) as never,
        subscribeSteer: (runId, listener) => steering.subscribe(runId, listener),
      },
      workers: new ScriptedWorkerRunPort(),
      policy: async (source) => ({
        modelRef: (await subthreads.isProjectLine(source.threadId ?? ""))
          ? PROJECT_MODEL
          : chat.descriptor.ref,
        systemInstructionRef: systemRef,
        policyVersion: "project-lines-policy",
        policies: [],
        capabilities: [],
        capabilityHandleRefs: [],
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
        ...common,
        mainThread,
        runs: repository.runLifecycle(ownerId, agentId, fence),
        ledger: repository.decisionLedger(),
        externalContent,
        registry: new InboxRunRegistry(),
        searchTexts: new Map(),
        wakeRuns: () => undefined,
        pollMs: 20,
        subthreads,
        steerRun: (runId, ref, text) => steering.steer(runId, { ref, modelContent: text }),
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
    inbox.onQueued(() => loop.wake());
    github?.onHeard(() => loop.wake());
    const gateway = buildHttpGatewayServer({
      publicOrigin: "https://himawari.test",
      ...(github ? { githubEvents: github.receive.bind(github) } : {}),
    });
    const relay = await serveProjectModelRelay(
      {
        ...projects.relay(runs.admission),
        maximumRequestBytes: 8 * 1024 * 1024,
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
      acceptance,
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
  let live = await service("service-1");
  let calls = 0;
  const approvals: ProjectApproval[] = [];

  const ownerRun = async () => {
    calls += 1;
    const ref = `owner:${calls}`;
    const main = await live.mainThread.ensure();
    await live.payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType: "text/plain",
        dataClassification: "private",
        plaintext: new TextEncoder().encode("主人的私房话"),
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
      capabilityHandleRef: null,
      arguments: args,
      dataClassification: "private",
    } as never)) as { value: Record<string, unknown> };
  const manage = async (args: Record<string, unknown>) =>
    (
      (await live.work.run(
        {
          runId: createRunId(await ownerRun()),
          toolCallId: `call-${calls}`,
          capabilityRef: PROJECT_CAPABILITY_REF,
          capabilityHandleRef: null,
          arguments: args,
          dataClassification: "private",
        } as never,
        {
          authorize: async (approval) => {
            if (approval) approvals.push(approval);
          },
        },
      )) as { value: Record<string, unknown> }
    ).value;
  const text = async (ref: string) => {
    const payload = await live.payloads.get(ref as never);
    return payload
      ? new TextDecoder().decode(await protector.unprotect({ ...scope, payload }))
      : "";
  };

  const bench: ProjectLineBench = {
    asked,
    checks,
    failures,
    modelResponses,
    answer: () => ({ text: "做好了" }),
    check: checker({ look: "ls" }),
    answeredBy: null,
    approvals,
    manage,
    acceptance: () => live.acceptance,
    open: async (input) =>
      (
        await manage({
          action: "start",
          project: "记账网页",
          title: "做记账网页",
          goal: "做一个记账网页",
          background: "给家里用",
          done_when: ["能记一笔并看到合计"],
          avoid: "不要上线",
          ...input,
        })
      )["subthread"] as string,
    send: (said, doneWhen) =>
      manage({
        action: "change",
        project: "记账网页",
        text: said,
        ...(doneWhen === undefined ? {} : { title: "改一处", done_when: doneWhen }),
      }),
    talkToMain: ownerRun,
    hear: (repository, signedWith) => live.hear(repository, signedWith),
    githubAccess: (line) =>
      githubAccessOf(live.github as ProjectGithub)(line, new AbortController().signal),
    stop: (threadId) => call("subthread_stop", { subthread: threadId, reason: "不要了" }),
    restart: async (kind) => {
      await live.stop(kind);
      instances += 1;
      live = await service(`service-${instances}`);
    },
    query,
    text,
    mainMessages: async () => {
      const main = await live.mainThread.ensure();
      const rows = query<{ content_ref: string }>(
        "SELECT content_ref FROM thread_messages WHERE thread_id = ? ORDER BY sequence",
        main,
      );
      return (await Promise.all(rows.map((row) => text(row.content_ref)))).join("\n");
    },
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
        "SELECT status FROM runs WHERE thread_id NOT IN (SELECT thread_id FROM project_lines)",
      ),
    until: async (what) => {
      const limit = Date.now() + 75_000;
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
      for (const server of [...proxies, upstream]) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  return bench;
}
