import { createHash } from "node:crypto";
import path from "node:path";
import type {
  ClockPort,
  EndedProjectRun,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
  ProjectLineRecord,
  ProjectStorePort,
  ThreadArtifactStorePort,
} from "@himawari-agent/application";
import type {
  RuntimeToolDescriptor,
  RuntimeToolInvocation,
} from "@himawari-agent/application/runtime-port";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import type { ThreadOnlineComputer } from "@himawari-agent/gateway-contracts";
import {
  ONLINE_BRIEF,
  ONLINE_FILES,
  ONLINE_GIVEN_FILES,
  ONLINE_INSTALL_FIRST,
  ONLINE_MAY_SUBMIT,
  ONLINE_RESULT,
  ONLINE_RESULT_BLOCKED,
  ONLINE_RESULT_FILES,
  ONLINE_RESULT_LEFT,
  ONLINE_SETUP_BRIEF,
  ONLINE_SETUP_DONE,
  PROJECT_LINE_CONTINUE,
  PROJECT_LINE_FAILED,
  renderPrompt,
  TOOL_ONLINE_COMPUTER,
} from "@himawari-agent/prompt-catalog";
import type {
  EgressBlock,
  EgressTraffic,
  ProjectLine,
  UserComputerProjects,
} from "@himawari-agent/runtime-sandbox/computers";
import { containsCredential } from "@himawari-agent/sensitive-capture";
import {
  ActionArgumentsError,
  type ActionFields,
  actionArguments,
  missingArguments,
  wrongArgument,
} from "./production-action-arguments.js";
import type { BrowserUpload } from "./production-browser-files.js";
import { chatFileName, formatFileSize } from "./production-chat-files.js";
import { computerOf, LineFileError, type ProjectLineFiles } from "./production-line-files.js";
import {
  budgetArgument,
  matterArgument,
  type ProjectDesk,
  type ProjectRunEndings,
  subthreadIdOf,
  textArgument,
  titleArgument,
} from "./production-subthreads.js";
import { SubthreadToolError } from "./production-thread-tasks.js";

export const ONLINE_TOOL = "online_computer";
export const ONLINE_CAPABILITY_REF = "owner.online-computer.use";
export const ONLINE_ACTIONS = ["start", "change"] as const;
type OnlineAction = (typeof ONLINE_ACTIONS)[number];

const TITLE_LIMIT = 20;
const MATTER_LIMIT = 64;
const TEXT_LIMIT = 4000;
const PATH_LIMIT = 1024;
const SITE_LIMIT = 253;
const SHOWN_LIMIT = 200;
const FAILURES_BEFORE_STUCK = 3;
const GIVEN = "files";
const DELIVERED = "deliver";
const SITE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$/u;
const COPY_NUMBER = / \(\d+\)(?=\.[^.]*$|$)/u;

const digest = (value: unknown, length = 32) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

export class OnlineToolError extends Error {
  readonly code:
    | "NOT_HERE"
    | "SITES_REQUIRED"
    | "SITES_INVALID"
    | "FILE_HAS_SECRET"
    | "NOT_ONLINE_COMPUTER"
    | "SUBTHREAD_CLOSED";

  constructor(code: OnlineToolError["code"]) {
    super(code);
    this.name = "OnlineToolError";
    this.code = code;
  }
}

export interface OnlineFilesRequest {
  readonly files: readonly { readonly path: string; readonly sizeBytes: number }[];
  readonly sites: readonly string[];
}

export interface OnlineSubmission {
  readonly sites: readonly string[];
  readonly what: string;
  readonly seenBy: string;
}

export interface OnlineConsent {
  readonly objective: string;
  readonly files: OnlineFilesRequest | null;
  readonly submission: OnlineSubmission | null;
}

export interface OnlineWorkHooks {
  readonly authorize: (consent?: OnlineConsent) => Promise<void>;
  readonly sendOut: (text: string, earlier: readonly string[]) => Promise<void>;
  readonly readFile: (file: string) => Promise<BrowserUpload>;
}

type FileSource = ThreadOnlineComputer["files"][number]["because"];

interface GivenFile {
  readonly name: string;
  readonly ref: string;
  readonly sizeBytes: number;
  readonly because: FileSource;
}

interface OnlineJob {
  readonly brief: string;
  readonly setup: string | null;
  readonly files: readonly GivenFile[];
  readonly sites: readonly string[];
  readonly submitTo: readonly string[];
}

export interface BroughtBack {
  readonly files: readonly { readonly path: string; readonly sizeBytes: number }[];
  readonly left: readonly { readonly name: string; readonly reason: string }[];
  readonly traffic: EgressTraffic | null;
}

export interface OnlineWorkRun {
  readonly runId: string;
  readonly threadId: string;
  readonly signal?: AbortSignal;
}

export interface OnlineWorkspace {
  place(input: {
    readonly runId: string;
    readonly threadId: string;
    readonly from: string;
    readonly sizeBytes: number;
    readonly source: AsyncIterable<Uint8Array>;
  }): Promise<string>;
}

export interface ProductionOnlineWorkOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly store: ProjectStorePort;
  readonly desk: ProjectDesk;
  readonly computers: UserComputerProjects;
  readonly files: Pick<ProjectLineFiles, "put" | "read" | "list">;
  readonly workspace: OnlineWorkspace;
  readonly artifacts: Pick<ThreadArtifactStorePort, "list">;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly onFailure?: (code: string, error: unknown) => void;
}

const field = (maxLength: number) => ({ type: "string", minLength: 1, maxLength }) as const;
const list = (maxLength: number) =>
  ({ type: "array", items: field(maxLength), minItems: 1, uniqueItems: true }) as const;

export function onlineToolDescriptor(): RuntimeToolDescriptor {
  return {
    name: ONLINE_TOOL,
    capabilityRef: ONLINE_CAPABILITY_REF,
    description: TOOL_ONLINE_COMPUTER.text,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ONLINE_ACTIONS] },
        title: field(TITLE_LIMIT),
        matter: field(MATTER_LIMIT),
        objective: field(TEXT_LIMIT),
        background: field(TEXT_LIMIT),
        done_when: field(TEXT_LIMIT),
        avoid: field(TEXT_LIMIT),
        deliver: field(TEXT_LIMIT),
        setup: field(TEXT_LIMIT),
        files: list(PATH_LIMIT),
        sites: list(SITE_LIMIT),
        publish_to: list(SITE_LIMIT),
        publish_what: field(SHOWN_LIMIT),
        publish_seen_by: field(SHOWN_LIMIT),
        budget: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
        subthread: field(256),
        text: field(TEXT_LIMIT),
      },
      required: ["action"],
      additionalProperties: false,
    },
  };
}

export const ONLINE_FIELDS: Readonly<Record<OnlineAction, ActionFields>> = {
  start: {
    required: ["title", "matter", "objective", "background", "done_when", "avoid", "deliver"],
    optional: [
      "setup",
      "files",
      "sites",
      "publish_to",
      "publish_what",
      "publish_seen_by",
      "budget",
    ],
  },
  change: { required: ["subthread", "text"], optional: ["budget"] },
};

const SUBMISSION_FIELDS = ["publish_to", "publish_what", "publish_seen_by"];

function strings(args: Readonly<Record<string, unknown>>, field: string): readonly string[] {
  const value = args[field];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw wrongArgument(field, "not_allowed_value");
  return [...new Set(value.map((item) => textArgument(item, PATH_LIMIT, field)))];
}

function sitesArgument(args: Readonly<Record<string, unknown>>, field: string): readonly string[] {
  const sites = strings(args, field).map((site) => site.toLowerCase());
  if (sites.some((site) => site.length > SITE_LIMIT || !SITE.test(site)))
    throw new OnlineToolError("SITES_INVALID");
  return sites;
}

function submissionArgument(args: Readonly<Record<string, unknown>>): OnlineSubmission | null {
  const missing = missingArguments(args, SUBMISSION_FIELDS);
  if (missing.length === SUBMISSION_FIELDS.length) return null;
  if (missing.length > 0) throw new ActionArgumentsError(missing);
  const sites = sitesArgument(args, "publish_to");
  if (sites.some((site) => site.startsWith("*"))) throw new OnlineToolError("SITES_INVALID");
  return {
    sites,
    what: textArgument(args["publish_what"], SHOWN_LIMIT, "publish_what"),
    seenBy: textArgument(args["publish_seen_by"], SHOWN_LIMIT, "publish_seen_by"),
  };
}

function readableText(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function distinctNames(names: readonly string[]): readonly string[] {
  const used = new Set<string>();
  return names.map((wanted) => {
    const { name: stem, ext } = path.posix.parse(wanted);
    let name = wanted;
    for (let number = 2; used.has(name.toLowerCase()); number += 1)
      name = `${stem} (${number})${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}

const fileLine = (file: { readonly path: string; readonly sizeBytes: number }) =>
  `- ${file.path}（${formatFileSize(file.sizeBytes)}）`;

const movedComputer = (threadId: string, setupRunId: string) =>
  `${threadId}:${digest(setupRunId, 12)}`;

const threadOf = (computer: string) => computer.replace(/:[0-9a-f]{12}$/u, "");

const trafficRef = (threadId: string, part: "setup" | "done") =>
  `online-traffic:${digest([threadId, part])}`;

function trafficShown(
  parts: readonly EgressTraffic[],
  submitTo: readonly string[],
): NonNullable<ThreadOnlineComputer["traffic"]> {
  const sites = new Map<string, boolean>();
  for (const { host, submitted } of parts.flatMap((part) => part.sites))
    sites.set(host, submitted || sites.get(host) === true);
  return {
    sites: [...sites].map(([host, submitted]) => ({
      host,
      submitted,
      agreed: submitted && submitTo.includes(host),
    })),
    blocked: parts.flatMap((part) => part.blocked).map((block) => ({ ...block })),
    more: parts.some((part) => part.more),
  };
}

const BLOCKED_BECAUSE: Readonly<Record<EgressBlock["reason"], string>> = {
  LEAVES_SOMETHING_BEHIND: "会在这个网站留下东西",
  NOT_JUDGED: "没能判断会不会在这个网站留下东西",
  BODY_NOT_SHOWN: "查看类的请求里夹带了内容",
  SITE_NOT_ALLOWED: "不在这台电脑能连的网站里",
};

const blockedLine = ({ host, method, path: place, reason }: EgressBlock) =>
  `- ${method === null ? "" : `${method} `}${host}${place ?? ""}：${BLOCKED_BECAUSE[reason]}`;

const backRef = (runId: string) => `online-back:${digest([runId])}`;

export class ProductionOnlineWork implements ProjectRunEndings {
  readonly #options: ProductionOnlineWorkOptions;
  readonly #uses = new Map<symbol, string>();

  constructor(options: ProductionOnlineWorkOptions) {
    this.#options = options;
  }

  get #scope() {
    return { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
  }

  async run(
    invocation: RuntimeToolInvocation,
    hooks: OnlineWorkHooks,
  ): Promise<{ readonly value: unknown }> {
    const conversation = await this.#options.desk.conversation(invocation.runId);
    if (conversation?.kind !== "main" && conversation?.kind !== "subthread")
      throw new OnlineToolError("NOT_HERE");
    const { action, args } = actionArguments(invocation.arguments, ONLINE_FIELDS);
    return action === "start"
      ? this.#start(invocation, conversation, args, hooks)
      : this.#change(invocation, conversation.threadId, args, hooks);
  }

  async #start(
    invocation: RuntimeToolInvocation,
    conversation: Parameters<ProjectDesk["room"]>[0],
    args: Readonly<Record<string, unknown>>,
    hooks: OnlineWorkHooks,
  ): Promise<{ readonly value: unknown }> {
    const { desk, store, clock } = this.#options;
    const openKey = digest([invocation.runId, invocation.toolCallId]);
    const opened = await desk.line(subthreadIdOf(openKey));
    if (opened) return { value: { started: true, subthread: opened.threadId } };
    const title = titleArgument(args["title"]);
    const matter = matterArgument(args["matter"]);
    const objective = textArgument(args["objective"], TEXT_LIMIT, "objective");
    const brief = renderPrompt(ONLINE_BRIEF, {
      objective,
      background: textArgument(args["background"], TEXT_LIMIT, "background"),
      doneWhen: textArgument(args["done_when"], TEXT_LIMIT, "done_when"),
      avoid: textArgument(args["avoid"], TEXT_LIMIT, "avoid"),
      deliver: textArgument(args["deliver"], TEXT_LIMIT, "deliver"),
    });
    const wantedSetup =
      args["setup"] === undefined ? null : textArgument(args["setup"], TEXT_LIMIT, "setup");
    const paths = strings(args, "files");
    const submission = submissionArgument(args);
    const wantedSites = [
      ...new Set([...sitesArgument(args, "sites"), ...(submission?.sites ?? [])]),
    ];
    const { layers, budgetMicros } = await desk.room(conversation, budgetArgument(args["budget"]));
    const uploads: {
      readonly path: string;
      readonly bytes: Uint8Array;
      readonly because: FileSource;
    }[] = [];
    for (const file of paths) {
      const { bytes } = await hooks.readFile(file);
      const text = readableText(bytes);
      if (text !== undefined && containsCredential(text))
        throw new OnlineToolError("FILE_HAS_SECRET");
      uploads.push({
        path: file,
        bytes,
        because: await this.#cameFrom(invocation.runId, file, bytes),
      });
    }
    const toAsk = uploads
      .filter(({ because }) => because === "agreed")
      .map(({ path: file, bytes }) => ({ path: file, sizeBytes: bytes.byteLength }));
    const limited = uploads.some(({ because }) => because !== "from_online");
    if (limited && wantedSites.length === 0) throw new OnlineToolError("SITES_REQUIRED");
    await hooks.sendOut(
      [
        brief,
        ...(wantedSetup === null ? [] : [wantedSetup]),
        ...(submission === null ? [] : [submission.what, submission.seenBy]),
        ...paths,
      ].join("\n"),
      [],
    );
    await hooks.authorize(
      toAsk.length > 0 || submission !== null
        ? {
            objective,
            files: toAsk.length > 0 ? { files: toAsk, sites: wantedSites } : null,
            submission,
          }
        : undefined,
    );
    const names = distinctNames(paths.map((file) => chatFileName(path.posix.basename(file))));
    const files: GivenFile[] = [];
    for (const [index, { bytes, because }] of uploads.entries()) {
      const ref = `online-file:${openKey}:${index}`;
      await this.#putBytes(ref, bytes, "application/octet-stream");
      files.push({ name: names[index] ?? `${index}`, ref, sizeBytes: bytes.byteLength, because });
    }
    const setup = limited ? wantedSetup : null;
    const listed = files.map(({ name, sizeBytes }) =>
      fileLine({ path: path.posix.join(GIVEN, name), sizeBytes }),
    );
    const job: OnlineJob = {
      brief: [
        brief,
        wantedSetup !== null && !limited
          ? renderPrompt(ONLINE_INSTALL_FIRST, { setup: wantedSetup })
          : "",
        listed.length === 0
          ? ""
          : limited
            ? renderPrompt(ONLINE_FILES, {
                files: listed.join("\n"),
                sites: wantedSites.join("、"),
              })
            : renderPrompt(ONLINE_GIVEN_FILES, { files: listed.join("\n") }),
        submission === null
          ? ""
          : renderPrompt(ONLINE_MAY_SUBMIT, {
              sites: submission.sites.join("、"),
              what: submission.what,
              seenBy: submission.seenBy,
            }),
      ].join(""),
      setup,
      files,
      sites: limited ? wantedSites : [],
      submitTo: submission?.sites ?? [],
    };
    const jobRef = `online-job:${openKey}`;
    await this.#put(jobRef, job);
    const { threadId } = await desk.open({
      openKey,
      parentThreadId: conversation.threadId,
      layers,
      matter,
      title,
      text: setup === null ? job.brief : renderPrompt(ONLINE_SETUP_BRIEF, { setup }),
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      ...(budgetMicros === undefined ? {} : { budgetMicros }),
      register: (threadId) =>
        store.openOnline({ ...this.#scope, threadId, jobRef, now: clock.now() }),
    });
    return { value: { started: true, subthread: threadId } };
  }

  async #change(
    invocation: RuntimeToolInvocation,
    parentThreadId: string,
    args: Readonly<Record<string, unknown>>,
    hooks: OnlineWorkHooks,
  ): Promise<{ readonly value: unknown }> {
    const { desk } = this.#options;
    const thread = await desk.child(parentThreadId, args["subthread"]);
    const text = textArgument(args["text"], TEXT_LIMIT, "text");
    const budgetMicros = budgetArgument(args["budget"]);
    const line = await this.#line(thread.threadId);
    if (line?.kind !== "online") throw new OnlineToolError("NOT_ONLINE_COMPUTER");
    if (thread.status !== "open") throw new OnlineToolError("SUBTHREAD_CLOSED");
    const job = await this.#jobOf(line);
    await hooks.sendOut(text, [job.brief]);
    await hooks.authorize();
    await desk.fund(thread, budgetMicros);
    await desk.say(thread.threadId, text, [invocation.runId, invocation.toolCallId]);
    return { value: { told: true, subthread: thread.threadId } };
  }

  async isOnline(threadId: string): Promise<boolean> {
    return (await this.#line(threadId))?.kind === "online";
  }

  async record(
    threadId: string,
    runIds: readonly string[],
  ): Promise<ThreadOnlineComputer | undefined> {
    const line = await this.#line(threadId);
    if (line?.kind !== "online") return undefined;
    const job = await this.#jobOf(line);
    const done = await this.#get<EgressTraffic>(trafficRef(threadId, "done"));
    const setup = await this.#get<EgressTraffic>(trafficRef(threadId, "setup"));
    const now = done ?? (await this.#traffic(line).catch(() => undefined));
    const back = await Promise.all(runIds.map((runId) => this.#get<BroughtBack>(backRef(runId))));
    return {
      putAway: done !== undefined,
      onlyTheseSites: [...job.sites],
      files: job.files.map(({ name, sizeBytes, because }) => ({ name, sizeBytes, because })),
      traffic: now ? trafficShown([...(setup ? [setup] : []), now], job.submitTo) : null,
      back: back.flatMap((one) => one?.files ?? []).map((file) => ({ ...file })),
      left: back.flatMap((one) => one?.left ?? []).map((file) => ({ ...file })),
    };
  }

  enter(threadId: string): () => void {
    const use = Symbol(threadId);
    this.#uses.set(use, threadId);
    return () => this.#uses.delete(use);
  }

  async maySubmit(computer: ProjectLine, url: string): Promise<boolean> {
    if (computer.ownerId !== this.#options.ownerId) return false;
    const line = await this.#line(threadOf(computer.line));
    if (
      line?.kind !== "online" ||
      line.projectId !== computer.project ||
      computerOf(line) !== computer.line
    )
      return false;
    if ((await this.#options.desk.line(line.threadId))?.status !== "open") return false;
    const job = await this.#jobOf(line);
    const target = URL.parse(url);
    return (
      !this.#settingUp(line, job) &&
      target?.protocol === "https:" &&
      target.port === "" &&
      job.submitTo.includes(target.hostname)
    );
  }

  async prepare(run: OnlineWorkRun): Promise<void> {
    const line = await this.#line(run.threadId);
    if (line?.kind !== "online") return;
    if ((await this.#options.desk.line(run.threadId))?.status !== "open")
      throw new Error("ONLINE_COMPUTER_PUT_AWAY");
    const job = await this.#jobOf(line);
    if (job.files.length === 0 || this.#settingUp(line, job)) return;
    const { computers, files } = this.#options;
    if (job.sites.length > 0)
      await computers.limitProjectLine({
        ownerId: this.#options.ownerId,
        project: line.projectId,
        line: computerOf(line),
        sites: job.sites,
      });
    const there = new Set(
      (await files.list(line, GIVEN, run.signal)).files.map((file) => file.path),
    );
    for (const { name, ref } of job.files) {
      const target = path.posix.join(GIVEN, name);
      if (there.has(target)) continue;
      await files.put(line, target, await this.#bytes(ref), run.signal);
    }
  }

  async collect(run: OnlineWorkRun): Promise<void> {
    const line = await this.#line(run.threadId);
    if (line?.kind !== "online") return;
    if (this.#settingUp(line, await this.#jobOf(line))) return;
    if (await this.#options.payloads.get(backRef(run.runId))) return;
    const files: { path: string; sizeBytes: number }[] = [];
    const left: { name: string; reason: string }[] = [];
    const missed = (name: string, reason: string, error: unknown) => {
      left.push({ name, reason });
      this.#options.onFailure?.("ONLINE_FILE_NOT_BROUGHT_BACK", error);
    };
    try {
      const made = await this.#options.files.list(line, DELIVERED, run.signal);
      if (made.more) left.push({ name: DELIVERED, reason: "文件太多，只拿回了前面这些" });
      for (const { path: file, sizeBytes } of made.files) {
        const name = path.posix.relative(DELIVERED, file);
        try {
          files.push({
            path: await this.#options.workspace.place({
              runId: run.runId,
              threadId: run.threadId,
              from: name,
              sizeBytes,
              source: this.#options.files.read(line, file, run.signal),
            }),
            sizeBytes,
          });
        } catch (error) {
          run.signal?.throwIfAborted();
          missed(name, "没有存进工作目录", error);
        }
      }
    } catch (error) {
      run.signal?.throwIfAborted();
      missed(DELIVERED, "那台电脑连不上，文件没有拿回来", error);
    }
    const traffic = await this.#traffic(line).catch((error: unknown) => {
      this.#options.onFailure?.("ONLINE_TRAFFIC_NOT_READ", error);
      return null;
    });
    await this.#put(backRef(run.runId), { files, left, traffic } satisfies BroughtBack);
  }

  async settleRuns(answer: (runId: string) => Promise<string | undefined>): Promise<void> {
    const failures: unknown[] = [];
    const attempt = async (work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        failures.push(error);
      }
    };
    const { store, computers, payloads, clock } = this.#options;
    for (const run of await store.listEndedRuns({ ...this.#scope, kind: "online" }))
      await attempt(async () => {
        await this.#ended(run, answer);
        await store.markReported({ ...this.#scope, threadId: run.threadId, runId: run.runId });
      });
    for (const { projectId, threadId, jobRef } of await store.listLeftOnline(this.#scope))
      await attempt(async () => {
        if ([...this.#uses.values()].includes(threadId)) return;
        const line = await this.#line(threadId);
        if (line) await this.#put(trafficRef(threadId, "done"), await this.#traffic(line));
        await computers.closeProject({ ownerId: this.#options.ownerId, project: projectId });
        const job = jobRef === null ? undefined : await this.#get<OnlineJob>(jobRef);
        for (const { ref } of job?.files ?? []) await payloads.delete(ref);
        await store.closeOnline({ ...this.#scope, projectId, now: clock.now() });
      });
    if (failures.length > 0) throw failures[0];
  }

  async #ended(
    run: EndedProjectRun,
    answer: (runId: string) => Promise<string | undefined>,
  ): Promise<void> {
    const { desk } = this.#options;
    const line = await this.#line(run.threadId);
    if (!line || run.status === "cancelled") return;
    if ((await desk.line(run.threadId))?.status !== "open") return;
    if (run.status === "completed") {
      const said = await answer(run.runId);
      if (said === undefined) throw new Error("ONLINE_COMPUTER_ANSWER_MISSING");
      const job = await this.#jobOf(line);
      const settingUp =
        this.#settingUp(line, job) || line.computer === movedComputer(line.threadId, run.runId);
      return settingUp
        ? this.#moveOver(line, job, run.runId, said)
        : this.#handBack(line, run.runId, said);
    }
    if (await desk.overBudget(run.threadId)) return;
    if (run.failuresInARow < FAILURES_BEFORE_STUCK)
      return desk.continueAfterFailure(run.threadId, run.runId, PROJECT_LINE_CONTINUE.text);
    return desk.stuck(
      run.threadId,
      run.runId,
      renderPrompt(PROJECT_LINE_FAILED, {
        times: String(run.failuresInARow),
        tool: ONLINE_TOOL,
      }),
    );
  }

  async #moveOver(
    line: ProjectLineRecord,
    job: OnlineJob,
    runId: string,
    answer: string,
  ): Promise<void> {
    const { computers, desk, store } = this.#options;
    const first = {
      ownerId: this.#options.ownerId,
      project: line.projectId,
      line: line.threadId,
    };
    if (line.computer === null) {
      const { kept } = await computers.keepProjectLine(first);
      if (!kept) throw new Error("ONLINE_COMPUTER_SETUP_LOST");
      await store.setComputer({
        ...this.#scope,
        threadId: line.threadId,
        computer: movedComputer(line.threadId, runId),
      });
    }
    await this.#put(trafficRef(line.threadId, "setup"), await computers.readProjectTraffic(first));
    await computers.closeProjectLine(first);
    await desk.say(line.threadId, renderPrompt(ONLINE_SETUP_DONE, { answer, brief: job.brief }), [
      runId,
      "set-up",
    ]);
  }

  async #handBack(line: ProjectLineRecord, runId: string, answer: string): Promise<void> {
    const back = (await this.#get<BroughtBack>(backRef(runId))) ?? {
      files: [],
      left: [{ name: DELIVERED, reason: "交回时中断了，文件没有拿回来" }],
      traffic: null,
    };
    const blocked = back.traffic?.blocked ?? [];
    await this.#options.desk.handBack(
      line.threadId,
      runId,
      renderPrompt(ONLINE_RESULT, {
        answer,
        files:
          back.files.length === 0
            ? ""
            : renderPrompt(ONLINE_RESULT_FILES, { files: back.files.map(fileLine).join("\n") }),
        left:
          back.left.length === 0
            ? ""
            : renderPrompt(ONLINE_RESULT_LEFT, {
                left: back.left.map(({ name, reason }) => `- ${name}：${reason}`).join("\n"),
              }),
        blocked:
          blocked.length === 0
            ? ""
            : renderPrompt(ONLINE_RESULT_BLOCKED, {
                blocked: blocked.map(blockedLine).join("\n"),
              }),
      }),
    );
  }

  async #cameFrom(runId: string, file: string, bytes: Uint8Array): Promise<FileSource> {
    const base = path.posix.basename(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { items } = await this.#options.artifacts.list({
      ...this.#scope,
      threadId: null,
      kind: null,
      latestOnly: true,
      search: base.replace(COPY_NUMBER, ""),
      before: null,
      limit: 100,
    });
    for (const artifact of items) {
      if (artifact.deletedAt !== null) continue;
      if (
        artifact.source === "upload" &&
        artifact.runId === runId &&
        artifact.copyRef !== null &&
        chatFileName(artifact.path) === base.replace(COPY_NUMBER, "") &&
        (await this.#bytes(artifact.copyRef).then(
          (sent) => createHash("sha256").update(sent).digest("hex") === sha256,
          () => false,
        ))
      )
        return "attached";
      if (
        artifact.sha256 === sha256 &&
        path.posix.basename(artifact.path) === base &&
        (await this.#line(artifact.threadId))?.kind === "online"
      )
        return "from_online";
    }
    return "agreed";
  }

  #traffic(line: ProjectLineRecord): Promise<EgressTraffic> {
    return this.#options.computers.readProjectTraffic({
      ownerId: this.#options.ownerId,
      project: line.projectId,
      line: computerOf(line),
    });
  }

  #settingUp(line: ProjectLineRecord, job: OnlineJob): boolean {
    return job.setup !== null && line.computer === null;
  }

  #line(threadId: string): Promise<ProjectLineRecord | undefined> {
    return this.#options.store.readLine({ ...this.#scope, threadId });
  }

  async #jobOf(line: ProjectLineRecord): Promise<OnlineJob> {
    const job = line.requirementsRef && (await this.#get<OnlineJob>(line.requirementsRef));
    if (!job) throw new Error("ONLINE_COMPUTER_JOB_MISSING");
    return job;
  }

  #put(ref: string, value: unknown): Promise<void> {
    return this.#putBytes(ref, new TextEncoder().encode(JSON.stringify(value)), "application/json");
  }

  async #putBytes(ref: string, plaintext: Uint8Array, contentType: string): Promise<void> {
    const { payloads, protector, clock } = this.#options;
    if (await payloads.get(ref)) return;
    await payloads.put(
      await protector.protect({
        ...this.#scope,
        ref,
        contentType,
        dataClassification: "private",
        plaintext,
        createdAt: clock.now(),
      }),
    );
  }

  async #get<Value>(ref: string): Promise<Value | undefined> {
    const payload = await this.#options.payloads.get(ref);
    return payload
      ? (JSON.parse(
          new TextDecoder().decode(
            await this.#options.protector.unprotect({ ...this.#scope, payload }),
          ),
        ) as Value)
      : undefined;
  }

  async #bytes(ref: string): Promise<Uint8Array> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload) throw new Error("ONLINE_COMPUTER_FILE_MISSING");
    return this.#options.protector.unprotect({ ...this.#scope, payload });
  }
}

export const onlineErrorCode = (error: unknown): ToolFailureCode =>
  error instanceof ActionArgumentsError ||
  error instanceof OnlineToolError ||
  error instanceof SubthreadToolError ||
  error instanceof LineFileError
    ? error.code
    : "ONLINE_COMPUTER_UNAVAILABLE";
