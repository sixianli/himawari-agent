import { createHash } from "node:crypto";
import {
  type ClockPort,
  type HeardProjectWordsRecord,
  herWordsPushKey,
  type OwnerRuleScope,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ProjectRecord,
  type ProjectStorePort,
  type ProjectWordsRecord,
  type ThreadCommandService,
  type PushOutboxStorePort,
} from "@himawari-agent/application";
import type { RuntimeToolInvocation } from "@himawari-agent/application/runtime-port";
import {
  PROJECT_COORDINATOR_BRIEF,
  PROJECT_COORDINATOR_EARLIER,
  PROJECT_COORDINATOR_IDEA,
  PROJECT_COORDINATOR_LINE_ASKED,
  PROJECT_COORDINATOR_LINE_HEARD,
  PROJECT_COORDINATOR_REPOSITORY,
  PROJECT_COORDINATOR_TAKES_OVER,
  PROJECT_COORDINATOR_WORDS,
  PROJECT_WORDS_COLUMN,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { ProjectDesk, SaidMessage } from "./production-subthreads.js";
import {
  type MovedShare,
  movedFromProject,
  movedToMainId,
  PROJECT_WORDS_EVENT_KIND,
  projectMessageId,
} from "./production-subthreads.js";

type Post = Parameters<ThreadCommandService["postAgentMessage"]>[0];

const PUSH_WINDOW_MS = 24 * 3_600_000;
export const COORDINATOR_LAYERS = 4;

export const PROJECT_ANSWER_FAILED = "刚才那句没处理成，再说一遍就行。";

export type ProjectSpeech = "ask" | "usable" | "done" | "stopped";
export const PROJECT_SPEECHES: readonly ProjectSpeech[] = ["ask", "usable", "done", "stopped"];
const RINGS: ReadonlySet<ProjectSpeech | "waiting"> = new Set(["ask", "done", "stopped"]);

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

export interface ProjectMessenger {
  readonly commands: Pick<ThreadCommandService, "postAgentMessage">;
  readonly push: Pick<PushOutboxStorePort, "enqueue">;
}

export interface ProjectTalkOptions {
  readonly scope: OwnerRuleScope;
  readonly store: ProjectStorePort;
  readonly desk: ProjectDesk;
  readonly messenger: ProjectMessenger;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly told: (projectId: string, runId: string, messageId: string) => Promise<void>;
  readonly choices: ProjectChoices | undefined;
}

export interface ProjectChoices {
  readonly under: (input: {
    readonly messageId?: string;
    readonly runId: string;
    readonly threadId: string;
    readonly alsoIn?: string;
    readonly labels: readonly string[];
  }) => Promise<void>;
  readonly ofRun: (runId: string) => Promise<readonly string[]>;
}

export interface ProjectQuote {
  readonly text: string;
  readonly after: string;
}

const saidId = (key: unknown) => projectMessageId(digest(key));

const flat = (value: string) => value.replace(/\s+/gu, "");

export const wordsWithFiles = ({ text, files }: Pick<SaidMessage, "text" | "files">): string =>
  files === undefined ? text : `${text}（附了文件：${files.join("、")}）`;

export class ProjectTalk {
  readonly #options: ProjectTalkOptions;

  constructor(options: ProjectTalkOptions) {
    this.#options = options;
  }

  async open(input: {
    readonly invocation: RuntimeToolInvocation;
    readonly main: string;
    readonly project: ProjectRecord;
    readonly said: readonly SaidMessage[];
    readonly earlier: readonly SaidMessage[];
    readonly idea: string | undefined;
    readonly repository: string | undefined;
  }): Promise<void> {
    const { invocation, main, project, said, earlier, idea, repository } = input;
    const { desk, scope, store, clock } = this.#options;
    await this.#keep(project, earlier);
    const kept = await this.#keep(project, said);
    const text = [
      renderPrompt(PROJECT_COORDINATOR_BRIEF, { project: project.name }),
      ...(earlier.length === 0
        ? []
        : [renderPrompt(PROJECT_COORDINATOR_EARLIER, { words: this.#lines(earlier) })]),
      ...(said.length === 0
        ? []
        : [renderPrompt(PROJECT_COORDINATOR_WORDS, { words: this.#lines(said) })]),
      ...(idea === undefined ? [] : [renderPrompt(PROJECT_COORDINATOR_IDEA, { idea })]),
      ...(repository === undefined
        ? []
        : [renderPrompt(PROJECT_COORDINATOR_REPOSITORY, { repository })]),
    ].join("\n\n");
    await desk.open({
      openKey: digest([project.id, "coordinator"]),
      parentThreadId: main,
      layers: COORDINATOR_LAYERS,
      matter: project.name,
      title: project.name,
      text,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      register: (threadId) =>
        store.setCoordinator({ ...scope, projectId: project.id, threadId, now: clock.now() }),
      ...(kept.length === 0
        ? {}
        : { event: { kind: PROJECT_WORDS_EVENT_KIND, sourceRef: kept.at(-1) as string } }),
    });
  }

  async tell(input: {
    readonly project: ProjectRecord;
    readonly coordinator: string;
    readonly said: readonly SaidMessage[];
    readonly earlier: readonly SaidMessage[];
  }): Promise<boolean> {
    const { project, coordinator, said, earlier } = input;
    const { desk, scope, store, clock } = this.#options;
    const known = new Set(await this.#keep(project, earlier));
    const kept = await this.#keep(project, said);
    if (kept.length === 0) return false;
    const before = earlier.filter(({ messageId }) => known.has(this.#wordsId(project, messageId)));
    const now = said.filter(({ messageId }) => kept.includes(this.#wordsId(project, messageId)));
    await store.resumeLine({ ...scope, threadId: coordinator, now: clock.now() });
    await desk.passWords(coordinator, {
      sourceRef: kept.at(-1) as string,
      text: [
        ...(before.length === 0
          ? []
          : [renderPrompt(PROJECT_COORDINATOR_EARLIER, { words: this.#lines(before) })]),
        renderPrompt(PROJECT_COORDINATOR_WORDS, { words: this.#lines(now) }),
      ].join("\n\n"),
    });
    return true;
  }

  async copyFromLine(input: {
    readonly project: ProjectRecord;
    readonly coordinator: string;
    readonly said: readonly SaidMessage[];
    readonly title: string;
    readonly makerHeard: boolean;
  }): Promise<void> {
    const { project, coordinator, said, title, makerHeard } = input;
    const { desk, scope, store, clock } = this.#options;
    await this.#keep(project, said);
    const last = said.at(-1);
    if (!last) return;
    const words = this.#lines(said);
    const sourceRef = this.#wordsId(project, last.messageId);
    if (makerHeard)
      return desk.say(coordinator, renderPrompt(PROJECT_COORDINATOR_LINE_HEARD, { title, words }), [
        sourceRef,
        "heard-in-line",
      ]);
    await store.resumeLine({ ...scope, threadId: coordinator, now: clock.now() });
    await desk.passWords(coordinator, {
      sourceRef,
      text: renderPrompt(PROJECT_COORDINATOR_LINE_ASKED, { title, words }),
    });
  }

  async sayInLine(
    project: ProjectRecord,
    threadId: string,
    text: string,
    key: unknown,
    waiting?: (runId: string) => Promise<boolean>,
  ): Promise<boolean> {
    const { store, clock } = this.#options;
    const words = (await store.listWords({ ...this.#scope, projectId: project.id })).filter(
      ({ saidThreadId }) => saidThreadId === threadId,
    );
    const open = words.filter(({ answeredAt }) => answeredAt === null);
    const answering = waiting
      ? (
          await Promise.all(open.map(async (one) => ((await waiting(one.saidRunId)) ? [one] : [])))
        ).flat()
      : open;
    const last = (waiting ? answering : words).at(-1);
    if (!last) return false;
    await this.#post(threadId, last.saidRunId, text, key);
    for (const { id } of answering)
      await store.markAnswered({ ...this.#scope, id, now: clock.now() });
    return true;
  }

  async hearOwnThread(project: ProjectRecord, runId: string): Promise<void> {
    const said = await this.#options.desk.said(runId);
    const moved = await this.#moved(project, said, "whole");
    await this.#keep(
      project,
      said.filter(({ messageId }) => !moved.has(messageId)),
    );
  }

  async moveToMain(
    project: ProjectRecord,
    coordinator: string,
    runId: string,
    share: MovedShare,
  ): Promise<boolean> {
    const { desk } = this.#options;
    const said = await desk.said(runId);
    if (said.length === 0) return false;
    const before = new Set([
      ...(await this.#moved(project, said, "whole")),
      ...(await this.#moved(project, said, "part")),
    ]);
    for (const { messageId } of said)
      if (!before.has(messageId))
        await desk.moveToMain(coordinator, messageId, movedToMainId(project.id, messageId, share));
    if (share === "part") await this.hearOwnThread(project, runId);
    return true;
  }

  async #moved(
    project: ProjectRecord,
    said: readonly SaidMessage[],
    share: MovedShare,
  ): Promise<ReadonlySet<string>> {
    const main = said.length === 0 ? undefined : await this.#options.desk.mainThread();
    if (main === undefined) return new Set();
    const copies = new Map(
      said.map(({ messageId }) => [movedToMainId(project.id, messageId, share), messageId]),
    );
    const there = await this.#options.desk.messages(
      main,
      [...copies.keys()].map((messageId) => ({ messageId })),
    );
    return new Set(there.flatMap(({ messageId }) => copies.get(messageId) ?? []));
  }

  async column(project: ProjectRecord, since?: string): Promise<string | undefined> {
    const words = (await this.#words(project)).filter(
      ({ saidAt }) => since === undefined || saidAt > since,
    );
    if (words.length === 0) return undefined;
    return renderPrompt(PROJECT_WORDS_COLUMN, { words: this.#lines(words) });
  }

  async quoted(project: ProjectRecord): Promise<string | undefined> {
    const words = await this.#words(project);
    return words.length === 0 ? undefined : this.#lines(words);
  }

  async takeOver(project: ProjectRecord): Promise<string> {
    return renderPrompt(PROJECT_COORDINATOR_TAKES_OVER, {
      project: project.name,
      words: this.#lines(await this.#words(project)),
    });
  }

  async said(
    project: ProjectRecord,
    { text, after }: ProjectQuote,
  ): Promise<SaidMessage | undefined> {
    const wanted = flat(text);
    if (wanted.length === 0) return undefined;
    return (await this.#words(project)).findLast(
      (words) => words.saidAt > after && flat(words.text).includes(wanted),
    );
  }

  async everSaid(project: ProjectRecord): Promise<string> {
    return (await this.#words(project)).map(({ text }) => text).join("\n");
  }

  async speak(
    project: ProjectRecord,
    invocation: { readonly runId: string; readonly toolCallId: string },
    speech: ProjectSpeech | "waiting",
    text: string,
    labels: readonly string[] = [],
  ): Promise<string> {
    const main = await this.#options.desk.mainThread();
    const last = (await this.#options.store.listWords({ ...this.#scope, projectId: project.id }))
      .filter(({ saidThreadId }) => saidThreadId === main)
      .at(-1);
    const opened =
      project.coordinatorThreadId === null
        ? undefined
        : await this.#options.desk.line(project.coordinatorThreadId);
    const runId = last?.saidRunId ?? opened?.openedByRunId;
    if (main === undefined || runId === undefined) throw new Error("PROJECT_MAIN_RUN_MISSING");
    const key = [invocation.runId, invocation.toolCallId];
    if (labels.length > 0)
      await this.#options.choices?.under({
        messageId: saidId(key),
        runId,
        threadId: main,
        ...(project.coordinatorThreadId === null ? {} : { alsoIn: project.coordinatorThreadId }),
        labels,
      });
    const messageId = await this.#post(main, runId, text, key);
    const now = this.#options.clock.now();
    await this.#options.store.noteSaying({ ...this.#scope, projectId: project.id, messageId, now });
    await this.#options.told(project.id, invocation.runId, messageId);
    if (!RINGS.has(speech)) return messageId;
    await this.#options.messenger.push.enqueue({
      ...(this.#scope as Pick<Post, "ownerId" | "agentId">),
      items: [
        {
          ...(this.#scope as Pick<Post, "ownerId" | "agentId">),
          sourceKey: await herWordsPushKey({ messageId }),
          kind: "reminder",
          sourceRef: messageId,
          threadId: main,
          createdAt: now,
          expiresAt: new Date(Date.parse(now) + PUSH_WINDOW_MS).toISOString(),
        },
      ],
      cursor: null,
      now,
    });
    return messageId;
  }

  async putAnswersBack(answer: (runId: string) => Promise<string | undefined>): Promise<void> {
    const { store, clock } = this.#options;
    const heard = await store.listHeardWords({
      ...this.#scope,
      sourceKind: PROJECT_WORDS_EVENT_KIND,
    });
    for (const run of new Set(heard.map(({ heardByRunId }) => heardByRunId))) {
      const together = heard.filter(({ heardByRunId }) => heardByRunId === run);
      const last = together.at(-1) as HeardProjectWordsRecord;
      if (last.heardStatus !== "cancelled") {
        const said =
          last.heardStatus === "completed"
            ? await answer(last.heardByRunId)
            : PROJECT_ANSWER_FAILED;
        if (said === undefined) throw new Error("PROJECT_ANSWER_MISSING");
        const key = [last.heardByRunId, "answer"];
        const labels = (await this.#options.choices?.ofRun(last.heardByRunId)) ?? [];
        if (labels.length > 0)
          await this.#options.choices?.under({
            messageId: saidId(key),
            runId: last.saidRunId,
            threadId: last.saidThreadId,
            labels,
          });
        const messageId = await this.#post(last.saidThreadId, last.saidRunId, said, key);
        await this.#options.told(last.projectId, last.heardByRunId, messageId);
      }
      for (const { id } of together)
        await store.markAnswered({ ...this.#scope, id, now: clock.now() });
    }
  }

  get #scope() {
    return this.#options.scope;
  }

  #wordsId(project: ProjectRecord, messageId: string): string {
    return `words:${digest([project.id, messageId])}`;
  }

  async #keep(project: ProjectRecord, said: readonly SaidMessage[]): Promise<readonly string[]> {
    const { store, clock } = this.#options;
    const kept: string[] = [];
    for (const { messageId, question, runId } of said) {
      const from = movedFromProject(messageId);
      if (from?.projectId === project.id && from.share === "part") continue;
      const id = this.#wordsId(project, messageId);
      const fresh = await store.keepWords({
        ...this.#scope,
        id,
        projectId: project.id,
        messageId,
        saidRunId: runId,
        ...(question === undefined ? {} : { questionMessageId: question.messageId }),
        now: clock.now(),
      });
      if (fresh) kept.push(id);
    }
    return kept;
  }

  async #words(project: ProjectRecord): Promise<readonly SaidMessage[]> {
    const words = await this.#options.store.listWords({ ...this.#scope, projectId: project.id });
    const read = await Promise.all(words.map((one) => this.#read(one)));
    return read.flatMap((one) => (one === undefined ? [] : [one]));
  }

  async #read(words: ProjectWordsRecord): Promise<SaidMessage | undefined> {
    const [said] = await this.#options.desk.messages(words.saidThreadId, [
      { messageId: words.messageId, questionMessageId: words.questionMessageId ?? undefined },
    ]);
    return said;
  }

  #lines(said: readonly SaidMessage[]): string {
    return said
      .map(
        (one) =>
          `- ${one.at}${one.question === undefined ? "" : `（在答这句：${one.question.text}）`}：${wordsWithFiles(one)}`,
      )
      .join("\n");
  }

  async #post(threadId: string, runId: string, text: string, key: unknown): Promise<string> {
    const { messenger, payloads, protector, clock } = this.#options;
    const id = digest(key);
    const contentRef = `project-said:${id}` as Post["contentRef"];
    if (!(await payloads.get(contentRef)))
      await payloads.put(
        await protector.protect({
          ...this.#scope,
          ref: contentRef,
          contentType: "text/plain",
          dataClassification: "private",
          plaintext: new TextEncoder().encode(text),
          createdAt: clock.now(),
        }),
      );
    const messageId = saidId(key);
    await messenger.commands.postAgentMessage({
      ...(this.#scope as Pick<Post, "ownerId" | "agentId">),
      threadId: threadId as Post["threadId"],
      runId: runId as Post["runId"],
      messageId: messageId as Post["messageId"],
      idempotencyKey: `project-said:${id}`,
      contentRef,
      dataClassification: "private",
      resultRef: contentRef,
      afterRunEnded: true,
    });
    return messageId;
  }
}
